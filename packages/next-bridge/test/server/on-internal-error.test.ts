import { setTimeout as sleep } from "node:timers/promises";
import { notFound, redirect } from "next/navigation";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  defineError,
  defineFile,
  defineGuard,
  defineHandler,
  defineStream,
  ErrForbidden,
  type ErrorDefinition,
  type GuardFunction,
  onInternalError,
} from "../../src/server/index";
import { call, json } from "./call";

const ErrLocked = defineError("LOCKED", 423);
const boom = new Error("boom");
const KEY = Symbol.for("next-go-bridge.onInternalError");

let log: ReturnType<typeof vi.spyOn>;
const listener = vi.fn<(error: unknown, request: NextRequest) => unknown>();
const unhandled: unknown[] = [];
const onUnhandled = (error: unknown) => unhandled.push(error);
beforeEach(() => {
  log = vi.spyOn(console, "error").mockImplementation(() => {});
  listener.mockReset();
  onInternalError(listener);
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
});
afterEach(async () => {
  await sleep(1);
  process.off("unhandledRejection", onUnhandled);
  vi.restoreAllMocks();
  Reflect.deleteProperty(globalThis, KEY);
  expect(unhandled).toEqual([]);
});

type Fail = (request: NextRequest) => unknown;
type Options = { before?: GuardFunction; errors?: ErrorDefinition[] };

/** The three builders, with a handler that calls `fail` before it sends anything. */
const builders = {
  defineHandler: (fail: Fail, options: Options = {}) =>
    defineHandler({
      ...options,
      handler: async function run({ request }) {
        await fail(request);
      },
    }),
  defineStream: (fail: Fail, options: Options = {}) =>
    defineStream({
      ...options,
      handler: async function* run({ request }) {
        await fail(request);
        yield 1;
      },
    }),
  defineFile: (fail: Fail, options: Options = {}) =>
    defineFile({
      ...options,
      handler: async function run({ request }) {
        await fail(request);
        return { body: "a" };
      },
    }),
};

function requestWith(signal?: AbortSignal): NextRequest {
  const request = new NextRequest("http://app.test/api/x");
  // The signal of a Request is only a copy.
  if (signal) Object.defineProperty(request, "signal", { value: signal });
  return request;
}
const context = { params: Promise.resolve({}) };

describe.each(Object.entries(builders))("%s", (_name, build) => {
  test("the listener gets the original error and the request, and the error is still logged", async () => {
    const request = requestWith();
    const response = await build(() => Promise.reject(boom))(request, context);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ code: "INTERNAL_SERVER_ERROR", message: "Internal server error" });
    expect(listener).toHaveBeenCalledOnce();
    expect(listener.mock.calls[0]![0]).toBe(boom);
    expect(listener.mock.calls[0]![1]).toBe(request);
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0]).toContain(boom);
  });

  test("an unregistered domain error is internal, but known errors are not", async () => {
    const fail = () => Promise.reject(ErrLocked.new("Locked"));
    expect((await call(build(fail, { errors: [ErrLocked] }))).status).toBe(423);
    expect((await call(build(() => Promise.reject(ErrForbidden.new("No"))))).status).toBe(403);
    expect((await call(build(() => notFound()))).status).toBe(404);
    await expect(call(build(() => redirect("/login")))).rejects.toThrow();
    expect(listener).not.toHaveBeenCalled();

    expect((await call(build(fail))).status).toBe(500);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener.mock.calls[0]![0]).toMatchObject({ code: "LOCKED" });
  });

  test("a guard that fails or returns nothing is reported", async () => {
    await call(build(() => {}, { before: defineGuard(() => Promise.reject(boom)) }));
    expect(listener).toHaveBeenLastCalledWith(boom, expect.any(NextRequest));
    await call(build(() => {}, { before: (async () => null) as unknown as GuardFunction }));
    expect(listener).toHaveBeenCalledTimes(2);
  });

  test("a listener that throws or rejects changes nothing, and its error is logged", async () => {
    const own = new Error("listener");
    for (const failing of [() => { throw own; }, () => Promise.reject(own)]) {
      log.mockClear();
      listener.mockImplementation(failing);
      const response = await call(build(() => Promise.reject(boom)));
      expect(response.status).toBe(500);
      expect((await response.json()).code).toBe("INTERNAL_SERVER_ERROR");
      await sleep(1);
      expect(log).toHaveBeenCalledTimes(2);
      expect(log.mock.calls[1]).toContain(own);
    }
  });

  test("the response does not wait for the listener", async () => {
    listener.mockReturnValue(new Promise(() => {}));
    expect((await call(build(() => Promise.reject(boom)))).status).toBe(500);
  });

  test("a client that leaves is not an error, but another error after it is", async () => {
    const leave = (thrown?: Error) => {
      const connection = new AbortController();
      const handler = build(async ({ signal }) => {
        connection.abort();
        throw thrown ?? signal.reason;
      });
      return handler(requestWith(connection.signal), context);
    };
    expect((await leave()).status).toBe(499);
    // The status does not matter, because nobody receives it.
    await leave(new TypeError("fetch failed", { cause: new Error("socket") }));
    expect(listener).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledOnce();
  });

  test("a guard that stops because the client left is not an error", async () => {
    const connection = new AbortController();
    const before = defineGuard(async ({ signal }) => {
      connection.abort();
      throw signal.reason;
    });
    expect((await build(() => {}, { before })(requestWith(connection.signal), context)).status).toBe(499);
    expect(listener).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });
});

test("rejected input is not reported", async () => {
  const handler = defineHandler({ body: z.object({ a: z.string() }), handler: async function run() {} });
  expect((await call(handler, json({}))).status).toBe(400);
  expect((await call(handler, json("{"))).status).toBe(400);
  expect((await call(handler, { ...json({ a: "" }), headers: { origin: "https://evil.test" } })).status).toBe(403);
  expect(listener).not.toHaveBeenCalled();
});

test("a result that JSON cannot represent is reported", async () => {
  await call(defineHandler({ handler: async function run() { return { n: 1n }; } }));
  expect(listener).toHaveBeenCalledWith(expect.any(TypeError), expect.any(NextRequest));
});

test("an error in the middle of a stream is reported once", async () => {
  const stream = (error: unknown) =>
    defineStream({
      errors: [ErrLocked],
      handler: async function* run() {
        yield 1;
        throw error;
      },
    });
  const request = requestWith();
  expect(await (await stream(boom)(request, context)).text()).toContain("INTERNAL_SERVER_ERROR");
  expect(listener.mock.calls).toEqual([[boom, request]]);
  expect(listener.mock.calls[0]![1]).toBe(request);
  expect(await (await call(stream(ErrLocked.new("Locked")))).text()).toContain("LOCKED");
  expect(listener).toHaveBeenCalledOnce();
});

test("an error in finally after the client left a stream is reported, but the disconnect is not", async () => {
  const stream = (cleanup: () => void) =>
    defineStream({
      handler: async function* run({ signal }) {
        try {
          yield 1;
          await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
        } finally {
          cleanup();
        }
      },
    });
  const leave = async (cleanup: () => void) => {
    const reader = (await call(stream(cleanup))).body!.getReader();
    await reader.read();
    await reader.cancel();
    await sleep(1);
  };
  await leave(() => {});
  expect(listener).not.toHaveBeenCalled();
  await leave(() => {
    throw boom;
  });
  expect(listener).toHaveBeenCalledExactlyOnceWith(boom, expect.any(NextRequest));
});

describe("the body of a file", () => {
  const file = (end: (controller: ReadableStreamDefaultController<Uint8Array>) => unknown, chunks = 1) => {
    let sent = 0;
    return defineFile({
      handler: async function run() {
        return {
          body: new ReadableStream<Uint8Array>(
            { pull: (controller) => (sent++ < chunks ? controller.enqueue(new Uint8Array(1)) : (end(controller) as void)) },
            { highWaterMark: 0 },
          ),
        };
      },
    });
  };

  test("an error is reported once, also before the first chunk", async () => {
    const request = requestWith();
    const response = await file((controller) => controller.error(boom))(request, context);
    expect(response.status).toBe(200);
    await expect(response.arrayBuffer()).rejects.toBe(boom);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener.mock.calls[0]![0]).toBe(boom);
    expect(listener.mock.calls[0]![1]).toBe(request);
    expect(log).toHaveBeenCalledOnce();

    expect((await call(file((controller) => controller.error(boom), 0))).status).toBe(500);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  test("a listener that throws does not change how the connection ends", async () => {
    listener.mockImplementation(() => {
      throw new Error("listener");
    });
    await expect((await call(file((controller) => controller.error(boom)))).arrayBuffer()).rejects.toBe(boom);
    expect(log).toHaveBeenCalledTimes(2);
  });

  test("a client that leaves is not reported", async () => {
    const reader = (await call(file(() => new Promise(() => {})))).body!.getReader();
    await reader.read();
    await reader.cancel();
    const connection = new AbortController();
    const response = await file(() => new Promise(() => {}))(requestWith(connection.signal), context);
    connection.abort();
    await expect(response.arrayBuffer()).rejects.toMatchObject({ name: "AbortError" });
    expect(listener).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });
});

test("a new listener replaces the old one", async () => {
  const next = vi.fn();
  onInternalError(next);
  await call(builders.defineHandler(() => Promise.reject(boom)));
  expect(next).toHaveBeenCalledOnce();
  expect(listener).not.toHaveBeenCalled();
});

test("a listener that was registered in another bundle is used", async () => {
  vi.resetModules();
  const other = await import("../../src/server/index");
  expect(other.onInternalError).not.toBe(onInternalError);
  const next = vi.fn();
  other.onInternalError(next);
  await call(builders.defineHandler(() => Promise.reject(boom)));
  expect(next).toHaveBeenCalledOnce();
});

test("without a listener, errors are only logged", async () => {
  Reflect.deleteProperty(globalThis, KEY);
  expect((await call(builders.defineHandler(() => Promise.reject(boom)))).status).toBe(500);
  expect(log).toHaveBeenCalledOnce();
});
