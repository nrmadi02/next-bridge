import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { defineError, defineFile } from "../../src/server/index";
import { call, json } from "./call";

const ErrLocked = defineError("LOCKED", 423);

let log: ReturnType<typeof vi.spyOn>;
const unhandled: unknown[] = [];
const onUnhandled = (error: unknown) => unhandled.push(error);
beforeEach(() => {
  log = vi.spyOn(console, "error").mockImplementation(() => {});
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
});
afterEach(async () => {
  await sleep(1);
  process.off("unhandledRejection", onUnhandled);
  vi.restoreAllMocks();
  expect(unhandled).toEqual([]);
});

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const bytes = (text: string) => new TextEncoder().encode(text);

/** A handler that returns `result`, which may be anything. */
const returning = (result: unknown) =>
  defineFile({
    handler: async function download() {
      return result as { body: string };
    },
  });

/** A source that sends `chunks`, then ends, fails, or waits forever. */
function source(chunks: unknown[], end: "close" | "wait" | Error = "close") {
  const cancel = vi.fn();
  const state = { pulled: 0, cancel };
  const body = new ReadableStream<any>(
    {
      pull(controller) {
        const index = state.pulled++;
        if (index < chunks.length) controller.enqueue(chunks[index]);
        else if (end === "close") controller.close();
        else if (end === "wait") return new Promise(() => {});
        else controller.error(end);
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  return { body, state };
}

async function expectInternalError(response: Response) {
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ code: "INTERNAL_SERVER_ERROR", message: "Internal server error" });
}

describe("body", () => {
  test.each<[string, () => unknown]>([
    ["string", () => "Halo é"],
    ["Blob", () => new Blob(["Halo é"], { type: "text/html" })],
    ["ArrayBuffer", () => bytes("Halo é").buffer],
    ["ArrayBufferView", () => new DataView(bytes("xHalo éx").buffer, 1, 7)],
    ["Buffer", () => Buffer.from("Halo é")],
    ["ReadableStream", () => source([bytes("Ha"), new Uint8Array(), bytes("lo é")]).body],
  ])("a %s is sent with the default headers", async (_name, body) => {
    const response = await call(returning({ body: body() }));
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual({
      "content-type": "application/octet-stream",
      "content-disposition": "attachment",
    });
    expect(await response.text()).toBe("Halo é");
  });

  test.each<[string, () => unknown]>([
    ["string", () => ""],
    ["Blob", () => new Blob([])],
    ["stream", () => source([]).body],
  ])("an empty %s is an empty file", async (_name, body) => {
    const response = await call(returning({ body: body() }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
  });

  test("the handler gets the same input as defineHandler, and changes the response with res", async () => {
    const handler = defineFile({
      params: z.object({ id: z.string() }),
      query: z.object({ tags: z.array(z.string()) }),
      body: z.object({ n: z.number() }),
      arrays: ["tags"],
      handler: async function download({ params, query, body, request, res }) {
        res.status(203);
        res.setCookie("a", "b");
        res.headers.set("x-id", "1");
        for (const name of ["content-type", "content-disposition", "content-length"]) res.headers.set(name, "7");
        return { body: `${params.id} ${query.tags} ${body.n} ${request.method}`, filename: "a.txt", contentType: "text/plain" };
      },
    });
    const response = await call(handler, { ...json({ n: 1 }), url: "/api/x?tags=t", params: { id: "u" } });
    expect(response.status).toBe(203);
    expect(Object.fromEntries(response.headers)).toEqual({
      "content-type": "text/plain",
      "content-disposition": 'attachment; filename="a.txt"',
      "set-cookie": "a=b; Path=/",
      "x-id": "1",
    });
    expect(await response.text()).toBe("u t 1 POST");
  });

  test.each<[string, unknown]>([
    ["undefined", undefined],
    ["null", null],
    ["a string", "text"],
    ["a Response", new Response("a")],
    ["no body", { filename: "a.txt" }],
    ["a null body", { body: null }],
    ["a number as the body", { body: 1 }],
    ["a Response as the body", { body: new Response("a") }],
  ])("%s is an error", async (_name, result) => {
    await expectInternalError(await call(returning(result)));
    expect(String(log.mock.calls[0]?.[0])).toMatch(/must return|returned a Response/);
  });

  test("a stream that is already being read is an error", async () => {
    const { body } = source([bytes("a")]);
    body.getReader();
    await expectInternalError(await call(returning({ body })));
  });

  test.each([204, 205])("status %i is an error, and the source is closed", async (status) => {
    const { body, state } = source([bytes("a")], "wait");
    const handler = defineFile({
      handler: async function download({ res }) {
        res.status(status);
        return { body };
      },
    });
    await expectInternalError(await call(handler));
    await settle();
    expect(state.cancel).toHaveBeenCalledTimes(1);
  });
});

describe("headers", () => {
  const disposition = async (filename: string, inline?: boolean) =>
    (await call(returning({ body: "", filename, inline }))).headers.get("content-disposition");

  test.each([
    ["", "attachment"],
    ["a b;c.txt", 'attachment; filename="a b;c.txt"'],
    ["d/a'(1)*.txt", "attachment; filename=\"d/a'(1)*.txt\""],
    ["é日😀.txt", "attachment; filename=\"___.txt\"; filename*=UTF-8''%C3%A9%E6%97%A5%F0%9F%98%80.txt"],
    ['a"b\\c%41', "attachment; filename=\"a_b_c_41\"; filename*=UTF-8''a%22b%5Cc%2541"],
    ["a\r\nX: 1\0\x7f", "attachment; filename=\"a__X: 1__\"; filename*=UTF-8''a%0D%0AX%3A%201%00%7F"],
    ["\ud800a\udc00", "attachment; filename=\"_a_\"; filename*=UTF-8''%EF%BF%BDa%EF%BF%BD"],
    // Every attr-char, and every other printable character.
    [
      "é!#$&+-.^_`|~09azAZ '()*,/:;<=>?@[]{}",
      "attachment; filename=\"_!#$&+-.^_`|~09azAZ '()*,/:;<=>?@[]{}\"; " +
        "filename*=UTF-8''%C3%A9!#$&+-.^_`|~09azAZ%20%27%28%29%2A%2C%2F%3A%3B%3C%3D%3E%3F%40%5B%5D%7B%7D",
    ],
  ])("file name %j", async (filename, expected) => {
    expect(await disposition(filename)).toBe(expected);
  });

  test("inline", async () => {
    expect(await disposition("a.pdf", true)).toBe('inline; filename="a.pdf"');
    expect(await disposition("", true)).toBe("inline");
    expect(await disposition("a.pdf", false)).toBe('attachment; filename="a.pdf"');
  });

  test.each(["text/plain\u0085", "text/plain\r\nx: 1", "text/plain\n", "\ttext/plain", "text/\0plain", "text/plain\x7f", "text/日", "text/é"])(
    "content type %j is an error, and the source is closed",
    async (contentType) => {
      const { body, state } = source([bytes("a")], "wait");
      await expectInternalError(await call(returning({ body, contentType })));
      await settle();
      expect(state.cancel).toHaveBeenCalledTimes(1);
    },
  );

  test("an empty content type is the default", async () => {
    const response = await call(returning({ body: "", contentType: "" }));
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
  });
});

describe("errors", () => {
  test("in the handler and up to the first chunk they are JSON", async () => {
    const locked = () => ErrLocked.new("Locked");
    const handlers = [
      defineFile({
        errors: [ErrLocked],
        handler: async function download() {
          throw locked();
        },
      }),
      ...[[], [new Uint8Array()]].map((chunks) =>
        defineFile({
          errors: [ErrLocked],
          handler: async function download({ res }) {
            res.headers.set("x-id", "1");
            return { body: source(chunks, locked()).body };
          },
        }),
      ),
    ];
    for (const handler of handlers) {
      const response = await call(handler);
      expect(response.status).toBe(423);
      expect(Object.fromEntries(response.headers)).toEqual({ "content-type": "application/json" });
      expect(await response.json()).toEqual({ code: "LOCKED", message: "Locked" });
    }
    expect(log).not.toHaveBeenCalled();
  });

  test("the control flow errors of Next.js are passed on, also from the source", async () => {
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
    await expect(call(returning({ body: source([], redirect).body }))).rejects.toBe(redirect);
    const notFound = Object.assign(new Error("x"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    expect((await call(returning({ body: source([], notFound).body }))).status).toBe(404);
  });

  test("after the first chunk they are logged and break the body, also if registered", async () => {
    for (const error of [new Error("disk"), ErrLocked.new("Locked")]) {
      log.mockClear();
      const response = await call(returning({ body: source([bytes("a")], error).body }));
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      expect((await reader.read()).value).toEqual(bytes("a"));
      await expect(reader.read()).rejects.toBe(error);
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0]).toContain(error);
    }
  });

  test("a chunk that is not bytes is an error, and the source is closed", async () => {
    const early = source(["text"], "wait");
    await expectInternalError(await call(returning({ body: early.body })));
    const late = source([bytes("a"), "text"], "wait");
    await expect((await call(returning({ body: late.body }))).text()).rejects.toThrow(TypeError);
    await settle();
    expect(early.state.cancel).toHaveBeenCalledTimes(1);
    expect(late.state.cancel).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(2);
  });

  test("a client sees a broken connection, not a shorter file", async () => {
    const handler = returning({ body: source([bytes("a"), bytes("b")], new Error("disk")).body });
    const server = createServer(async (_request, res) => {
      const response = await call(handler);
      try {
        for await (const chunk of response.body!) res.write(chunk);
        res.end();
      } catch {
        res.destroy(); // Like Next.js.
      }
    }).listen(0);
    await once(server, "listening");
    const response = fetch(`http://localhost:${(server.address() as AddressInfo).port}`);
    await expect(response.then((response) => response.blob())).rejects.toThrow();
    server.close();
  });
});

describe("a client that reads slowly or leaves", () => {
  test("the source is not read ahead of the client", async () => {
    const { body, state } = source(Array.from({ length: 10 }, () => bytes("a")));
    const reader = (await call(returning({ body }))).body!.getReader();
    await settle();
    expect(state.pulled).toBe(1);
    await reader.read();
    await settle();
    expect(state.pulled).toBe(1);
    await reader.read();
    await settle();
    expect(state.pulled).toBe(2);
    await reader.cancel();
  });

  test("cancelling the response cancels the source with the same reason", async () => {
    const { body, state } = source([bytes("a")], "wait");
    const reader = (await call(returning({ body }))).body!.getReader();
    await reader.read();
    const pending = reader.read();
    await settle();
    await reader.cancel("gone");
    expect((await pending).done).toBe(true);
    expect(state.cancel).toHaveBeenCalledExactlyOnceWith("gone");
    expect(log).not.toHaveBeenCalled();
  });

  test("an aborted request cancels the source and ends the response", async () => {
    const abort = new AbortController();
    const { body, state } = source([bytes("a")], "wait");
    const response = await call(returning({ body }), { signal: abort.signal });
    const reader = response.body!.getReader();
    await reader.read();
    const pending = reader.read();
    await settle();
    abort.abort();
    await expect(pending).rejects.toThrow("aborted");
    expect(state.cancel).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalled();
  });

  test("leaving before the first chunk, also while the handler runs", async () => {
    for (const early of [true, false]) {
      const abort = new AbortController();
      const { body, state } = source([], "wait");
      const handler = defineFile({
        handler: async function download() {
          if (early) abort.abort();
          return { body };
        },
      });
      const response = call(handler, { signal: abort.signal });
      await settle();
      abort.abort();
      expect((await response).status).toBe(499);
      expect(state.cancel).toHaveBeenCalledTimes(1);
    }
    expect(log).not.toHaveBeenCalled();
  });

  test("a handler or source that stops because of the signal is not an error", async () => {
    for (const where of ["handler", "first chunk", "later"]) {
      const abort = new AbortController();
      const handler = defineFile({
        handler: async function download({ request }) {
          const { signal } = request;
          const aborted = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
          if (where === "handler") await aborted;
          const chunks = where === "later" ? [bytes("a")] : [];
          const body = new ReadableStream<Uint8Array>(
            {
              async pull(controller) {
                const chunk = chunks.shift();
                if (!chunk) await aborted;
                else controller.enqueue(chunk);
              },
            },
            { highWaterMark: 0 },
          );
          aborted.catch(() => {});
          return { body };
        },
      });
      const response = call(handler, { signal: abort.signal });
      if (where === "later") {
        const text = (await response).text();
        await settle();
        abort.abort();
        await expect(text).rejects.toThrow("aborted");
      } else {
        await settle();
        abort.abort();
        expect((await response).status).toBe(499);
      }
    }
    expect(log).not.toHaveBeenCalled();
  });

  test("a source that fails while it is cancelled is ignored", async () => {
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(bytes("a")),
      cancel: () => Promise.reject(new Error("cleanup")),
    });
    await (await call(returning({ body }))).body!.cancel();
    expect(log).not.toHaveBeenCalled();
  });

  test("the listener on the signal is removed at the end", async () => {
    const abort = new AbortController();
    const { body, state } = source([bytes("a")]);
    expect(await (await call(returning({ body }), { signal: abort.signal })).text()).toBe("a");
    abort.abort();
    await settle();
    expect(state.cancel).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });
});

test("reading request data during a prerender is passed on to Next.js", async () => {
  const dynamic = Object.assign(new Error("x"), { digest: "DYNAMIC_SERVER_USAGE" });
  const handler = defineFile({
    handler: async function download() {
      throw dynamic;
    },
  });
  await expect(call(handler)).rejects.toBe(dynamic);
});
