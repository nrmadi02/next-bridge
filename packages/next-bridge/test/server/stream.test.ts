import { AsyncLocalStorage } from "node:async_hooks";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { defineError, defineStream, ErrNotFound } from "../../src/server/index";
import { call, json } from "./call";

const ErrLocked = defineError("LOCKED", 423);
const ErrStock = defineError<{ available: number }>()("INSUFFICIENT_STOCK", 409);
const DONE = "event: done\ndata: {}\n\n";
const data = (value: unknown) => `event: data\ndata: ${JSON.stringify(value)}\n\n`;

let log: ReturnType<typeof vi.spyOn>;
const unhandled: unknown[] = [];
const onUnhandled = (error: unknown) => unhandled.push(error);
beforeEach(() => {
  log = vi.spyOn(console, "error").mockImplementation(() => {});
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
});
afterEach(async () => {
  vi.useRealTimers();
  await sleep(1);
  process.off("unhandledRejection", onUnhandled);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  expect(unhandled).toEqual([]);
});

/** Lets everything run that does not wait for a timer or for I/O. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A promise that rejects when `signal` fires, like fetch does. */
const until = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));

function open(response: Response) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  return { read: async () => decoder.decode((await reader.read()).value), cancel: (reason?: unknown) => reader.cancel(reason) };
}

describe("events", () => {
  test("sends the exact bytes and headers", async () => {
    const response = await call(
      defineStream({
        params: z.object({ id: z.string() }),
        query: z.object({ tags: z.array(z.string()) }),
        body: z.object({ prompt: z.string() }),
        arrays: ["tags"],
        handler: async function* chat({ params, query, body }) {
          yield { text: `${params.id} ${query.tags} ${body.prompt}` };
          yield { text: "two\nlines", at: new Date(0) };
          yield null;
        },
      }),
      { ...json({ prompt: "Halo é" }), url: "/api/x?tags=a", params: { id: "1" } },
    );
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual({
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    });
    expect(await response.text()).toBe(
      'event: data\ndata: {"text":"1 a Halo é"}\n\n' +
        'event: data\ndata: {"text":"two\\nlines","at":"1970-01-01T00:00:00.000Z"}\n\n' +
        "event: data\ndata: null\n\n" +
        "event: done\ndata: {}\n\n",
    );
  });

  test("a generator without chunks sends headers and done", async () => {
    const response = await call(
      defineStream({
        handler: async function* none({ res }) {
          res.status(202);
          res.setCookie("a", "b");
        },
      }),
    );
    expect(response.status).toBe(202);
    expect(response.headers.get("set-cookie")).toBe("a=b; Path=/");
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(await response.text()).toBe(DONE);
  });

  test("res works until the first event, and the stream headers always win", async () => {
    const response = await call(
      defineStream({
        handler: async function* chat({ res }) {
          res.status(201);
          res.headers.set("x-id", "1");
          res.headers.set("content-type", "text/plain");
          res.headers.set("cache-control", "public");
          res.headers.set("x-accel-buffering", "yes");
          res.headers.set("content-length", "1");
          yield 1;
          res.status(202);
          res.headers.set("x-id", "2");
        },
      }),
    );
    expect(await response.text()).toBe(data(1) + DONE);
    expect(response.status).toBe(201);
    expect(Object.fromEntries(response.headers)).toEqual({
      "x-id": "1",
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    });
  });

  test("the generator advances only when the client wants the next chunk", async () => {
    const steps: number[] = [];
    const response = await call(
      defineStream({
        handler: async function* count() {
          for (let i = 1; i <= 3; i++) {
            steps.push(i);
            yield i;
          }
        },
      }),
    );
    const client = open(response);
    await settle();
    expect(steps).toEqual([1]);
    expect(await client.read()).toBe(data(1));
    await settle();
    expect(steps).toEqual([1]);
    expect(await client.read()).toBe(data(2));
    await settle();
    expect(steps).toEqual([1, 2]);
    await client.cancel();
  });

  test("the generator keeps the async context of the handler, also in finally", async () => {
    const storage = new AsyncLocalStorage<string>();
    const seen: unknown[] = [];
    const handler = defineStream({
      handler: async function* chat() {
        try {
          for (;;) {
            seen.push(storage.getStore());
            yield 1;
          }
        } finally {
          seen.push(storage.getStore());
        }
      },
    });
    // Next.js reads the body after the handler's context has ended.
    const client = open(await storage.run("request", () => call(handler)));
    await client.read();
    await client.read();
    await client.cancel();
    await settle();
    expect(seen).toEqual(["request", "request", "request"]);
  });
});

describe("errors", () => {
  const failing = (before: number, thrown: () => unknown) =>
    defineStream({
      errors: [ErrStock],
      handler: async function* chat() {
        for (let i = 0; i < before; i++) yield i;
        throw thrown();
      },
    });

  test("before the first chunk they are JSON", async () => {
    const response = await call(failing(0, () => ErrStock.new({ available: 2 }, "Not enough")));
    expect(response.status).toBe(409);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.text()).toBe('{"code":"INSUFFICIENT_STOCK","message":"Not enough","data":{"available":2}}');
  });

  test("validation errors are JSON, and the handler does not run", async () => {
    const run = vi.fn();
    const handler = defineStream({
      body: z.object({ prompt: z.string() }),
      handler: async function* chat() {
        run();
        yield 1;
      },
    });
    const response = await call(handler, json({}));
    expect(response.status).toBe(400);
    expect((await response.json()).data.issues[0].path).toBe("body.prompt");
    expect(run).not.toHaveBeenCalled();
    expect((await call(handler, { ...json({}), headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
  });

  test("options are checked when the stream is defined", () => {
    const handler = async function* chat() {};
    expect(() => defineStream({ maxBodySize: NaN, handler })).toThrow(RangeError);
    expect(() => defineStream({ trustedOrigins: ["x"], handler })).toThrow(TypeError);
  });

  test("after the first chunk they are the last event", async () => {
    const text = await (await call(failing(2, () => ErrStock.new({ available: 2 }, "Not enough")))).text();
    expect(text).toBe(
      `${data(0)}${data(1)}event: error\ndata: {"code":"INSUFFICIENT_STOCK","message":"Not enough","data":{"available":2}}\n\n`,
    );
    expect(log).not.toHaveBeenCalled();
  });

  test("unknown and unregistered errors are masked and logged", async () => {
    const masked = `${data(0)}event: error\ndata: {"code":"INTERNAL_SERVER_ERROR","message":"Internal server error"}\n\n`;
    expect(await (await call(failing(1, () => new Error("secret")))).text()).toBe(masked);
    expect(await (await call(failing(1, () => ErrLocked.new("secret")))).text()).toBe(masked);
    expect(log).toHaveBeenCalledTimes(2);
    vi.stubEnv("NODE_ENV", "development");
    expect(await (await call(failing(1, () => new Error("detail")))).text()).toContain('"message":"detail"');
  });

  test("redirect() works before the first chunk only", async () => {
    const redirect = () => Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
    await expect(call(failing(0, redirect))).rejects.toThrow("NEXT_REDIRECT");
    expect(await (await call(failing(1, redirect))).text()).toContain('"code":"INTERNAL_SERVER_ERROR"');
  });

  test("a thrown value without a text form still ends the response", async () => {
    const thrown = () => Object.create(null);
    const body = { code: "INTERNAL_SERVER_ERROR", message: "Internal server error" };
    expect(await (await call(failing(0, thrown))).json()).toEqual(body);
    expect(await (await call(failing(1, thrown))).text()).toContain(`event: error\ndata: ${JSON.stringify(body)}\n\n`);
  });

  test("notFound() and ErrNotFound are the same error", async () => {
    const notFound = () => Object.assign(new Error("x"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    expect((await call(failing(0, notFound))).status).toBe(404);
    for (const thrown of [notFound, () => ErrNotFound.new("Not found")]) {
      expect(await (await call(failing(1, thrown))).text()).toBe(
        `${data(0)}event: error\ndata: {"code":"NOT_FOUND","message":"Not found"}\n\n`,
      );
    }
  });

  test.each([
    ["undefined", undefined],
    ["a function", () => {}],
    ["a bigint", 1n],
    ["a Response", new Response()],
  ])("a chunk that is %s ends the stream, and finally runs", async (_name, bad) => {
    for (const before of [0, 1]) {
      const cleanup = vi.fn();
      const response = await call(
        defineStream({
          handler: async function* chat() {
            try {
              for (let i = 0; i < before; i++) yield i as any;
              yield bad as any;
              yield "never";
            } finally {
              cleanup();
            }
          },
        }),
      );
      const text = await response.text();
      const body = '{"code":"INTERNAL_SERVER_ERROR","message":"Internal server error"}';
      expect(text).toBe(before === 0 ? body : `${data(0)}event: error\ndata: ${body}\n\n`);
      expect(response.status).toBe(before === 0 ? 500 : 200);
      expect(cleanup).toHaveBeenCalledTimes(1);
    }
  });

  test.each([204, 205])("status %i is an error", async (status) => {
    const cleanup = vi.fn();
    const response = await call(
      defineStream({
        handler: async function* chat({ res }) {
          try {
            res.status(status);
            yield 1;
          } finally {
            cleanup();
          }
        },
      }),
    );
    expect(response.status).toBe(500);
    await settle();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  test("a handler that is not an async generator is an error", async () => {
    // @ts-expect-error
    const response = await call(defineStream({ handler: async function chat() {} }));
    expect(response.status).toBe(500);
    expect(String(log.mock.calls[0]?.[0])).toContain("async function*");
  });
});

describe("heartbeat", () => {
  const PING = ": ping\n\n";
  const slow = (finish: Promise<void>) =>
    defineStream({
      handler: async function* chat() {
        yield 1;
        await finish;
        yield 2;
      },
    });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  });

  test("pings every 15 s while the generator waits, and stops at the end", async () => {
    let finish = () => {};
    const response = await call(slow(new Promise((resolve) => (finish = resolve))));
    expect(vi.getTimerCount()).toBe(0);
    const client = open(response);
    expect(await client.read()).toBe(data(1));

    for (let i = 0; i < 2; i++) {
      const next = client.read();
      await vi.advanceTimersByTimeAsync(14_999);
      await vi.advanceTimersByTimeAsync(1);
      expect(await next).toBe(PING);
    }
    const next = client.read();
    finish();
    expect(await next).toBe(data(2));
    expect(await client.read()).toBe(DONE);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("no ping is sent before the first chunk", async () => {
    let finish = () => {};
    const waiting = new Promise<void>((resolve) => (finish = resolve));
    const pending = call(
      defineStream({
        handler: async function* chat() {
          await waiting;
          throw ErrNotFound.new("Gone");
        },
      }),
    );
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    finish();
    expect((await pending).status).toBe(404);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("pings do not pile up for a client that does not read, nor advance the generator", async () => {
    let steps = 0;
    const response = await call(
      defineStream({
        handler: async function* chat() {
          for (;;) yield ++steps;
        },
      }),
    );
    const client = open(response);
    expect(await client.read()).toBe(data(1));
    await vi.advanceTimersByTimeAsync(150_000);
    expect(steps).toBe(1);
    expect(await client.read()).toBe(PING);
    expect(await client.read()).toBe(data(2));
    await settle();
    expect(steps).toBe(2);
    await client.cancel();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a ping that answers a read does not make the generator run ahead", async () => {
    let finish = () => {};
    let steps = 0;
    const waiting = new Promise<void>((resolve) => (finish = resolve));
    const response = await call(
      defineStream({
        handler: async function* chat() {
          yield ++steps;
          await waiting;
          for (;;) yield ++steps;
        },
      }),
    );
    const client = open(response);
    await client.read();
    const ping = client.read();
    await settle();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await ping).toBe(PING);
    const next = client.read();
    finish();
    expect(await next).toBe(data(2));
    await settle();
    expect(steps).toBe(2);
    await client.cancel();
  });

  test("the timer is cleared after an error and does not keep the process alive", async () => {
    const response = await call(
      defineStream({
        handler: async function* chat() {
          yield 1;
          throw ErrNotFound.new("Gone");
        },
      }),
    );
    const interval = vi.spyOn(globalThis, "setInterval");
    const client = open(response);
    await client.read();
    expect(vi.getTimerCount()).toBe(1);
    expect((interval.mock.results[0]?.value as NodeJS.Timeout).hasRef()).toBe(false);
    expect(await client.read()).toContain("event: error");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("disconnect", () => {
  /** Yields once and then waits, with or without honoring the signal. */
  function waiting({ before = 1, honor = true }: { before?: number; honor?: boolean } = {}) {
    const state = { signal: undefined as AbortSignal | undefined, cleaned: 0, finish: () => {} };
    const promise = new Promise<void>((resolve) => (state.finish = resolve));
    const handler = defineStream({
      handler: async function* chat({ signal }) {
        state.signal = signal;
        try {
          for (let i = 0; i < before; i++) yield i;
          await (honor ? until(signal) : promise);
          yield "late";
        } finally {
          state.cleaned++;
        }
      },
    });
    return { state, handler };
  }

  test("cancel fires the signal and runs finally", async () => {
    const { state, handler } = waiting();
    const client = open(await call(handler));
    await client.read();
    const pending = client.read();
    await settle();
    await client.cancel(new Error("bye"));
    await pending;
    await settle();
    expect(state.signal?.reason).toEqual(new Error("bye"));
    expect(state.cleaned).toBe(1);
    expect(log).not.toHaveBeenCalled();
  });

  test("cancel without reading, as Next.js does for HEAD, runs finally", async () => {
    const { state, handler } = waiting();
    await (await call(handler)).body!.cancel();
    await settle();
    expect(state.signal?.aborted).toBe(true);
    expect(state.cleaned).toBe(1);
  });

  test("cancel does not wait for a promise that ignores the signal", async () => {
    const { state, handler } = waiting({ honor: false });
    const client = open(await call(handler));
    await client.read();
    void client.read();
    await settle();
    await client.cancel();
    await settle();
    expect(state.signal?.aborted).toBe(true);
    expect(state.cleaned).toBe(0);
    state.finish();
    await settle();
    expect(state.cleaned).toBe(1);
    expect(log).not.toHaveBeenCalled();
  });

  test.each([true, false])("request.signal works before the first chunk (honored: %s)", async (honor) => {
    const { state, handler } = waiting({ before: 0, honor });
    const client = new AbortController();
    const pending = call(handler, { signal: client.signal });
    await settle();
    client.abort();
    await pending;
    expect(state.signal?.aborted).toBe(true);
    state.finish();
    await settle();
    expect(state.cleaned).toBe(1);
    expect(log).not.toHaveBeenCalled();
  });

  test("request.signal works after the first chunk", async () => {
    const { state, handler } = waiting();
    const request = new AbortController();
    const client = open(await call(handler, { signal: request.signal }));
    await client.read();
    const pending = client.read();
    request.abort();
    await expect(pending).rejects.toThrow();
    await settle();
    expect(state.cleaned).toBe(1);
    expect(log).not.toHaveBeenCalled();
  });

  test("the handler does not run if the client has already left", async () => {
    const { state, handler } = waiting();
    await call(handler, { signal: AbortSignal.abort() });
    expect(state.signal).toBeUndefined();
  });

  test("signal does not fire after a normal end", async () => {
    let seen: AbortSignal | undefined;
    const request = new AbortController();
    const handler = defineStream({
      handler: async function* chat({ signal }) {
        seen = signal;
        yield 1;
      },
    });
    await (await call(handler, { signal: request.signal })).text();
    request.abort();
    expect(seen?.aborted).toBe(false);
  });

  test("other errors after a disconnect are logged", async () => {
    const handler = defineStream({
      handler: async function* chat() {
        try {
          yield 1;
        } finally {
          throw new Error("cleanup failed");
        }
      },
    });
    await (await call(handler)).body!.cancel();
    await settle();
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toContain("cleanup failed");
  });

  test("an AbortError without a disconnect is a normal error", async () => {
    const handler = defineStream({
      handler: async function* chat() {
        yield 1;
        AbortSignal.abort().throwIfAborted();
      },
    });
    expect(await (await call(handler)).text()).toContain("INTERNAL_SERVER_ERROR");
    expect(log).toHaveBeenCalledTimes(1);
  });

  // The request and response adapters of Next.js itself, on a real connection.
  test.each([0, 1])("a closed connection stops the generator after %i chunks", async (before) => {
    const { NodeNextRequest, NodeNextResponse } = await import("next/dist/server/base-http/node.js" as string);
    const { NextRequestAdapter, signalFromNodeResponse } = await import(
      "next/dist/server/web/spec-extension/adapters/next-request.js" as string
    );
    const { sendResponse } = await import("next/dist/server/send-response.js" as string);
    let started = () => {};
    let cleaned = () => {};
    const isStarted = new Promise<void>((resolve) => (started = resolve));
    const isCleaned = new Promise<void>((resolve) => (cleaned = resolve));
    const handler = defineStream({
      handler: async function* chat({ signal }) {
        started();
        try {
          for (let i = 0; i < before; i++) yield i;
          // Rejects with an AbortError whose cause is the reason of the signal.
          await sleep(60_000, undefined, { signal });
        } finally {
          cleaned();
        }
      },
    });
    let served: Promise<void> | undefined;
    const server = createServer((req, res) => {
      const nodeReq = new NodeNextRequest(req);
      const request: NextRequest = NextRequestAdapter.fromNodeNextRequest(nodeReq, signalFromNodeResponse(res));
      served = handler(request, { params: Promise.resolve({}) }).then((response) =>
        sendResponse(nodeReq, new NodeNextResponse(res), response),
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const client = new AbortController();
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
      const pending = fetch(url, { signal: client.signal });
      pending.catch(() => {});
      await isStarted;
      if (before > 0) expect(await open(await pending).read()).toBe(data(0));
      client.abort();
      await isCleaned;
      await served;
      expect(log).not.toHaveBeenCalled();
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

test("a stream is never prerendered, even if it reads no request data", async () => {
  // What `request.headers` does during a prerender. Any error must reach Next.js, whatever its shape.
  const bailout = new Error("dynamic");
  const handler = defineStream({
    handler: async function* clock() {
      yield 1;
    },
  });
  const request = { method: "GET", signal: new AbortController().signal, get headers() { throw bailout; } };
  await expect(handler(request as unknown as NextRequest, { params: Promise.resolve({}) })).rejects.toBe(bailout);
});
