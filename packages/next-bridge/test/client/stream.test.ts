import type { ServerResponse } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeError, createClient } from "../../src/client";
import { createServerClient } from "../../src/client/server";
import { type SseEvent, SseParser } from "../../src/client/stream";
import { json, manifestOf, rejection, TestServer } from "./helpers";

const next = vi.hoisted(() => ({ headers: vi.fn(), cookies: vi.fn() }));
vi.mock("next/headers", () => next);

const setCookie = vi.fn();
const unhandled = vi.fn();
const server = new TestServer();
beforeAll(async () => {
  process.on("unhandledRejection", unhandled);
  await server.start();
});
afterAll(async () => {
  server.stop();
  await new Promise((resolve) => setTimeout(resolve, 20));
  process.off("unhandledRejection", unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});
beforeEach(() => {
  server.reset();
  vi.clearAllMocks();
  next.headers.mockImplementation(async () => new Headers({ cookie: "session=abc" }));
  next.cookies.mockImplementation(async () => ({
    set: setCookie,
    getAll: () => [{ name: "session", value: "abc" }],
  }));
  vi.stubGlobal("location", new URL(`${server.url}/page`));
  vi.stubEnv("NEXT_BRIDGE_URL", server.url);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const manifest = manifestOf({
  "chat.watch": {
    kind: "stream",
    segments: ["api", "chat", { name: "id", catchAll: false }],
    input: "query",
  },
  "chat.ask": { kind: "stream", method: "POST", segments: ["api", "ask"], body: true },
});
const browser: any = createClient(manifest);
const rsc: any = createServerClient(manifest);
const watch = (options?: object) => browser.chat.watch.stream("1", options);

const DONE = "event: done\ndata: {}\n\n";
const data = (value: unknown) => `event: data\ndata: ${JSON.stringify(value)}\n\n`;
const start = (response: ServerResponse, text = "", headers = {}) => {
  response.writeHead(200, { "content-type": "text/event-stream", ...headers });
  response.write(text);
};
/** Sends a complete response. */
const reply = (text: string, headers = {}) => {
  server.handle = (response) => {
    start(response, text, headers);
    response.end();
  };
};
/** Sends `text`, keeps the response open, and resolves once the client has disconnected. */
const hold = (text: string) =>
  new Promise<void>((resolve) => {
    server.handle = (response) => {
      response.on("close", resolve);
      start(response, text);
    };
  });

/** Collects the chunks, and the error if there is one. */
async function collect(stream: AsyncIterable<unknown>) {
  const chunks: unknown[] = [];
  try {
    for await (const chunk of stream) chunks.push(chunk);
  } catch (error: any) {
    return { chunks, error };
  }
  return { chunks };
}

describe("parser", () => {
  const text = [
    '\uFEFFevent: data\ndata: {"text":"Halo 👋 é漢"}\n\n',
    ": ping\n\n",
    'event: data\r\ndata: {"a":\r\ndata: 1}\r\n\r\n',
    ":ping\r\r",
    "event:data\rdata:[2]\r\r",
    "event: other\ndata: x\nid: 1\nretry\n\n",
    "data: no name\n\n",
    "event: data\ndata:  3\n\nevent: data\ndata: 4\n\n",
    DONE,
  ].join("");
  const bytes = new TextEncoder().encode(text);
  const expected: SseEvent[] = [
    { name: "data", data: '{"text":"Halo 👋 é漢"}' },
    { name: "data", data: '{"a":\n1}' },
    { name: "data", data: "[2]" },
    { name: "other", data: "x" },
    { name: "", data: "no name" },
    { name: "data", data: " 3" },
    { name: "data", data: "4" },
    { name: "done", data: "{}" },
  ];
  const parse = (...pieces: Uint8Array[]) => {
    const parser = new SseParser();
    return pieces.flatMap((piece) => parser.push(piece));
  };

  it("does not depend on where the network splits the bytes", () => {
    for (let at = 0; at <= bytes.length; at++) {
      expect(parse(bytes.subarray(0, at), bytes.subarray(at)), `split at ${at}`).toEqual(expected);
    }
    expect(parse(...Array.from(bytes, (byte) => Uint8Array.of(byte)))).toEqual(expected);
  });

  it("delivers an event as soon as its blank line arrives, also with \\r", () => {
    const parser = new SseParser();
    const push = (value: string) => parser.push(new TextEncoder().encode(value));
    expect(push("event: a\r\ndata: 1\r\n\r")).toEqual([{ name: "a", data: "1" }]);
    expect(push("\n")).toEqual([]);
    expect(push("data: 2\n\n")).toEqual([{ name: "", data: "2" }]);
  });

  it("does not deliver an incomplete event", () => {
    expect(parse(new TextEncoder().encode("event: data\ndata: 1\n"))).toEqual([]);
  });

  it("is not quadratic for a large chunk in small pieces", () => {
    const parser = new SseParser();
    const size = 4_000_000;
    const large = new TextEncoder().encode(`event: data\ndata: ${"x".repeat(size)}\n\n`);
    const events: SseEvent[] = [];
    for (let i = 0; i < large.length; i += 8) events.push(...parser.push(large.subarray(i, i + 8)));
    expect(events[0]?.data).toHaveLength(size);
  });
});

describe("stream", () => {
  it("has only the members of a stream", () => {
    expect(Object.keys(browser.chat.watch).sort()).toEqual(["isError", "stream"]);
    expect(typeof browser.chat.watch).toBe("object");
    expect(browser.chat.watch.then).toBeUndefined();
  });

  it("yields the chunks, and ignores comments and unknown events", async () => {
    reply(`${data({ a: "é" })}: ping\n\nevent: new\ndata: ?\n\n${data(null)}${data(2)}${DONE}`);
    expect(await collect(watch())).toEqual({ chunks: [{ a: "é" }, null, 2] });
    reply(DONE);
    expect(await collect(watch())).toEqual({ chunks: [] });
  });

  it("yields a chunk before the next one is sent", async () => {
    let open: ServerResponse | undefined;
    server.handle = (response) => start((open = response), data(0));
    const chunks: unknown[] = [];
    for await (const chunk of watch()) {
      chunks.push(chunk);
      if (chunks.length < 3) open?.write(data(chunks.length));
      else open?.end(DONE);
    }
    expect(chunks).toEqual([0, 1, 2]);
  });

  it("sends the input like a JSON operation", async () => {
    reply(DONE);
    await collect(browser.chat.watch.stream({ id: "a/b", q: ["x", "y"] }, { headers: { "x-a": "1" } }));
    expect(server.last).toMatchObject({ method: "GET", url: "/api/chat/a%2Fb?q=x&q=y" });
    expect(server.last.headers["x-a"]).toBe("1");
    await collect(browser.chat.ask.stream({ body: { q: "é" } }));
    expect(server.last).toMatchObject({ method: "POST", url: "/api/ask", body: '{"q":"é"}' });
    expect(server.last.headers["content-type"]).toBe("application/json");
    expect((await collect(browser.chat.watch.stream(".."))).error).toBeInstanceOf(TypeError);
  });

  it("sends the request when iteration starts, and can be iterated once", async () => {
    reply(data(1) + DONE);
    const stream = watch();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.requests).toHaveLength(0);
    expect(await collect(stream)).toEqual({ chunks: [1] });
    const { chunks, error } = await collect(stream);
    expect(chunks).toEqual([]);
    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toMatch(/chat\.watch.*once/);
    expect(server.requests).toHaveLength(1);
  });

  it("keeps the connection usable after a complete stream", async () => {
    const closed = vi.fn();
    server.handle = (response) => {
      response.on("close", () => closed(response.writableFinished));
      start(response, data(1) + DONE);
      setTimeout(() => response.end(), 20);
    };
    expect(await collect(watch())).toEqual({ chunks: [1] });
    await vi.waitFor(() => expect(closed).toHaveBeenCalledWith(true));
  });
});

describe("errors", () => {
  it("reports a JSON error like a JSON operation", async () => {
    server.handle = (response) => json(response, 423, { code: "LOCKED", message: "no", data: { a: 1 } });
    const { error } = await collect(watch());
    expect(error).toBeInstanceOf(BridgeError);
    expect(error).toMatchObject({ code: "LOCKED", message: "no", status: 423, data: { a: 1 } });
    expect(browser.chat.watch.isError(error, "LOCKED")).toBe(true);
    expect(browser.chat.watch.isError(error, "OTHER")).toBe(false);
  });

  it.each([
    ["JSON", 200, { "content-type": "application/json" }, "[1]"],
    ["HTML", 200, { "content-type": "text/html" }, "<p>"],
    ["no content type", 200, {}, "x"],
    ["204", 204, {}, ""],
    ["an HTML error", 502, { "content-type": "text/html" }, "<p>"],
  ])("rejects %s", async (_name, status, headers, body) => {
    server.handle = (response) => response.writeHead(status, headers as {}).end(body);
    const { error } = await collect(watch());
    expect(error).toMatchObject({ code: "INVALID_RESPONSE", status, data: { body } });
  });

  it("accepts parameters in the content type", async () => {
    reply(data(1) + DONE, { "content-type": "Text/Event-Stream; charset=utf-8" });
    expect(await collect(watch())).toEqual({ chunks: [1] });
  });

  it("rejects redirects", async () => {
    server.handle = (response) => response.writeHead(307, { location: "/x" }).end();
    expect((await collect(rsc.chat.watch.stream("1"))).error).toMatchObject({
      code: "INVALID_RESPONSE",
      status: 307,
    });
  });

  it("throws an error event after the earlier chunks, and closes the connection", async () => {
    const body = { code: "LOCKED", message: "no", data: { a: 1 } };
    const closed = hold(`${data(1)}${data(2)}event: error\ndata: ${JSON.stringify(body)}\n\n`);
    const { chunks, error } = await collect(watch());
    expect(chunks).toEqual([1, 2]);
    expect(error).toBeInstanceOf(BridgeError);
    expect(error).toMatchObject({ ...body, status: 200 });
    await closed;
  });

  it.each([
    ["a chunk", "event: data\ndata: {oops\n\n", "{oops"],
    ["a chunk without data", "event: data\n\n", ""],
    ["an error", 'event: error\ndata: {"code":1}\n\n', '{"code":1}'],
    ["an error that is not JSON", "event: error\ndata: oops\n\n", "oops"],
  ])("rejects %s with invalid content", async (_name, text, body) => {
    const closed = hold(data(1) + text);
    const { chunks, error } = await collect(watch());
    expect(chunks).toEqual([1]);
    expect(error).toMatchObject({ code: "INVALID_RESPONSE", status: 200, data: { body } });
    await closed;
  });

  it("reports a stream that ends or breaks without `done`", async () => {
    reply(`${data(1)}event: data\ndata: 2\n`);
    const ended = await collect(watch());
    expect(ended.chunks).toEqual([1]);
    expect(ended.error).toMatchObject({ code: "STREAM_TRUNCATED", status: 200, data: undefined, operation: "chat.watch" });

    server.handle = (response) => {
      start(response, data(1));
      setTimeout(() => response.destroy(), 20);
    };
    const broken = await collect(watch());
    expect(broken.chunks).toEqual([1]);
    expect(broken.error).toMatchObject({ code: "STREAM_TRUNCATED", status: 200 });
    expect(broken.error.cause).toBeInstanceOf(Error);
  });

  it("reports a failure before the response as NETWORK_ERROR", async () => {
    server.handle = (response) => response.destroy();
    expect((await collect(watch())).error).toMatchObject({ code: "NETWORK_ERROR", status: undefined });
  });
});

describe("cancellation", () => {
  const reason = new Error("page closed");

  it("throws the original reason before, while waiting, and during the stream", async () => {
    expect((await collect(watch({ signal: AbortSignal.abort(reason) }))).error).toBe(reason);
    expect(server.requests).toHaveLength(0);

    const waiting = new AbortController();
    server.handle = () => waiting.abort(reason);
    expect((await collect(watch({ signal: waiting.signal }))).error).toBe(reason);

    const during = new AbortController();
    const closed = hold(data(1));
    const chunks: unknown[] = [];
    const error = await rejection(
      (async () => {
        for await (const chunk of watch({ signal: during.signal })) {
          chunks.push(chunk);
          // Later, so the client is waiting for the next chunk.
          setTimeout(() => during.abort(), 20);
        }
      })(),
    );
    expect(chunks).toEqual([1]);
    expect(error).toBe(during.signal.reason);
    expect(error).toHaveProperty("name", "AbortError");
    await closed;
  });

  it.each([data(1) + data(2) + DONE, data(1) + DONE])("ignores data that is buffered", async (text) => {
    const controller = new AbortController();
    reply(text);
    const chunks: unknown[] = [];
    const error = await rejection(
      (async () => {
        for await (const chunk of watch({ signal: controller.signal })) {
          chunks.push(chunk);
          controller.abort(reason);
        }
      })(),
    );
    expect(chunks).toEqual([1]);
    expect(error).toBe(reason);
  });

  it("closes the connection on abort even if nobody is reading", async () => {
    const controller = new AbortController();
    const closed = hold(data(1));
    const iterator = watch({ signal: controller.signal })[Symbol.asyncIterator]();
    await iterator.next();
    controller.abort(reason);
    await closed;
    expect(await rejection(iterator.next())).toBe(reason);
    expect(await iterator.next()).toEqual({ done: true, value: undefined });
  });

  it("ends a pending read if the body does not follow the signal", async () => {
    // In dev, Next returns a clone of the response.
    const cancelled = vi.fn();
    const body = new ReadableStream({
      start: (controller) => controller.enqueue(new TextEncoder().encode(data(1))),
      cancel: cancelled,
    });
    const headers = { "content-type": "text/event-stream" };
    vi.stubGlobal("fetch", async () => new Response(body, { headers }));
    const controller = new AbortController();
    setTimeout(() => controller.abort(reason), 20);
    expect(await collect(rsc.chat.watch.stream("1", { signal: controller.signal }))).toEqual({
      chunks: [1],
      error: reason,
    });
    expect(cancelled).toHaveBeenCalledTimes(1);
  });

  it("leaves no listener on the caller's signal", async () => {
    const { signal } = new AbortController();
    const add = vi.spyOn(signal, "addEventListener");
    const remove = vi.spyOn(signal, "removeEventListener");
    reply(data(1) + DONE);
    await collect(watch({ signal }));
    expect(add).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith("abort", add.mock.calls[0]?.[1]);
  });

  it.each(["break", "return", "throw"])("closes the connection on %s", async (how) => {
    for (const client of [browser, rsc]) {
      const closed = hold(data(1) + data(2));
      const leave = async () => {
        for await (const _ of client.chat.watch.stream("1")) {
          if (how === "break") break;
          if (how === "return") return;
          throw reason;
        }
      };
      if (how === "throw") expect(await rejection(leave())).toBe(reason);
      else await leave();
      await closed;
    }
  });

  it("stops a pending read when the iterator is closed", async () => {
    const closed = hold(data(1));
    const iterator = watch()[Symbol.asyncIterator]();
    await iterator.next();
    const pending = iterator.next();
    expect(await iterator.return()).toEqual({ done: true, value: undefined });
    expect(await pending).toEqual({ done: true, value: undefined });
    await closed;
  });

  it("stops a pending request when the iterator is closed", async () => {
    let iterator: AsyncIterator<unknown>;
    const closed = new Promise<void>((resolve) => {
      server.handle = (response) => {
        response.on("close", resolve);
        void iterator.return?.();
      };
    });
    iterator = watch()[Symbol.asyncIterator]();
    expect(await iterator.next()).toEqual({ done: true, value: undefined });
    await closed;
  });
});

describe("server client", () => {
  it("forwards cookies and applies Set-Cookie before the first chunk", async () => {
    reply(data(1) + DONE, { "set-cookie": "a=1; Path=/" });
    for await (const _ of rsc.chat.watch.stream("1")) {
      expect(setCookie).toHaveBeenCalledWith("a", "1", { path: "/" });
    }
    expect(setCookie).toHaveBeenCalledTimes(1);
    expect(server.last.headers.cookie).toBe("session=abc");
  });

  it("always gives fetch its own signal, so React does not share the response", async () => {
    const real = globalThis.fetch;
    const fetch = vi.fn((...args: Parameters<typeof real>) => real(...args));
    vi.stubGlobal("fetch", fetch);
    reply(data(1) + DONE);
    const { signal } = new AbortController();
    for (const options of [undefined, undefined, { signal }, { signal }]) {
      expect(await collect(rsc.chat.watch.stream("1", options))).toEqual({ chunks: [1] });
    }
    await collect(rsc.chat.ask.stream({ body: 1 }));
    const signals = fetch.mock.calls.map(([, init]) => init?.signal);
    for (const own of signals) expect(own).toBeInstanceOf(AbortSignal);
    expect(new Set([signal, ...signals]).size).toBe(6);
  });

  it("does not turn errors from Next into a BridgeError", async () => {
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;push;/;307;" });
    vi.stubGlobal("fetch", () => Promise.reject(redirect));
    expect((await collect(rsc.chat.watch.stream("1"))).error).toBe(redirect);
    const dynamic = new Error("Dynamic server usage");
    next.headers.mockRejectedValue(dynamic);
    expect((await collect(rsc.chat.watch.stream("1"))).error).toBe(dynamic);
  });

  it("refuses to cache user data", async () => {
    const { error } = await collect(rsc.chat.watch.stream("1", { cache: "force-cache" }));
    expect(error).toBeInstanceOf(TypeError);
    expect(server.requests).toHaveLength(0);
  });
});
