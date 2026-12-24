import { getEventListeners } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { forbidden, notFound, redirect } from "next/navigation";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createServerClient } from "../../src/client/server";
import type { ManifestOperation } from "../../src/codegen/ir";
import { defineError, defineFile, defineHandler, defineStream, ErrNotFound, onInternalError } from "../../src/server/index";
import { json, manifestOf, rejection, TestServer } from "./helpers";

const next = vi.hoisted(() => ({ headers: vi.fn(), cookies: vi.fn(), connection: vi.fn(), cacheTag: vi.fn() }));
vi.mock("next/headers", () => ({ headers: next.headers, cookies: next.cookies }));
vi.mock("next/cache", () => ({ cacheTag: next.cacheTag }));
vi.mock("next/server", async (importActual) => ({ ...(await importActual<object>()), connection: next.connection }));

/** Answers the calls that use HTTP. */
const server = new TestServer();
beforeAll(() => server.start());
afterAll(() => server.stop());

const incoming = { host: "app.example.com", cookie: "session=abc", authorization: "Bearer t", "user-agent": "browser" };
let stored: { name: string; value: string }[] = [];
const setCookie = vi.fn();
const log = vi.spyOn(console, "error").mockImplementation(() => {});
const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
const unhandled = vi.fn();
process.on("unhandledRejection", unhandled);
afterAll(() => void process.off("unhandledRejection", unhandled));

beforeEach(() => {
  server.reset();
  server.handle = (response) => json(response, 200, "http");
  vi.clearAllMocks();
  stored = [{ name: "session", value: "abc" }];
  next.headers.mockImplementation(async () => new Headers(incoming));
  next.cookies.mockImplementation(async () => ({ set: setCookie, getAll: () => stored }));
  next.connection.mockImplementation(async () => {});
  next.cacheTag.mockImplementation(() => {
    throw new Error("`cacheTag()` can only be called inside a `use cache` function");
  });
  setCookie.mockReset();
  vi.stubEnv("PORT", String(server.port));
  vi.stubEnv("NEXT_BRIDGE_URL", undefined);
});
afterEach(async () => {
  await sleep(5);
  expect(unhandled).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});

/** A client with the operation `call`, whose route exports `route`. */
function client(route: object | (() => Promise<object>), op: Partial<ManifestOperation> = {}, options = {}) {
  const load = vi.fn(typeof route === "function" ? (route as () => Promise<object>) : async () => route);
  const api: any = createServerClient(manifestOf({ call: op }, options), { direct: { call: load } });
  return { call: api.call, load };
}

type Handler = (request: NextRequest, context: { params: Promise<any> }) => unknown;
const get = (handler: Handler, op?: Partial<ManifestOperation>) => client({ GET: handler }, op).call;

describe("request", () => {
  it("gives the handler what it would get over HTTP", async () => {
    let request!: NextRequest;
    const handler = async (received: NextRequest) => {
      request = received;
      return Response.json(await received.json());
    };
    const { call } = client({ PATCH: handler }, { method: "PATCH", segments: ["api", "a b"], input: "query", body: true }, { basePath: "/base" });
    expect(await call({ q: "é&", tags: ["1", "2"], body: { a: 1 } })).toEqual({ a: 1 });

    expect(request.method).toBe("PATCH");
    // Next removes the base path. NextRequest shows a loopback address as "localhost", also over HTTP.
    expect(request.url).toBe(`http://localhost:${server.port}/api/a%20b?q=%C3%A9%26&tags=1&tags=2`);
    expect(request.nextUrl.searchParams.getAll("tags")).toEqual(["1", "2"]);
    expect(request.cookies.get("session")?.value).toBe("abc");
    expect(Object.fromEntries(request.headers)).toEqual({
      cookie: "session=abc",
      authorization: "Bearer t",
      "content-type": "application/json",
      accept: "*/*",
      "accept-language": "*",
      "sec-fetch-mode": "cors",
      "user-agent": "node",
      host: `127.0.0.1:${server.port}`,
      "x-forwarded-host": `127.0.0.1:${server.port}`,
      "x-forwarded-port": String(server.port),
      "x-forwarded-proto": "http",
      "x-forwarded-for": "127.0.0.1",
    });
    expect(server.requests).toEqual([]);
  });

  it("ignores a Host header of the caller, like fetch", async () => {
    let host: (string | null)[] = [];
    const call = get((request) => {
      host = [request.headers.get("host"), request.headers.get("x-forwarded-host")];
      return Response.json(1);
    });
    await call(undefined, { headers: { host: "evil.example.com" } });
    const own = `127.0.0.1:${server.port}`;
    expect(host).toEqual([own, own]);
  });

  it("sends forms with their files", async () => {
    const handler = async (request: NextRequest) => {
      const form = await request.formData();
      const file = form.get("file") as File;
      return Response.json([form.getAll("tag"), file.name, file.type, await file.text()]);
    };
    const { call } = client({ POST: handler }, { method: "POST", input: "form" });
    const file = new File(["text"], "é.txt", { type: "text/x-a" });
    expect(await call({ tag: ["a", "b"], file })).toEqual([["a", "b"], "é.txt", "text/x-a", "text"]);
  });

  it("decodes the params", async () => {
    const segments = ["api", { name: "id", catchAll: false }, { name: "rest", catchAll: "optional" }] as ManifestOperation["segments"];
    const call = get(async (_request, context) => {
      expect(context.params).toBeInstanceOf(Promise);
      return Response.json(await context.params);
    }, { segments });
    expect(await call({ id: "a/b %2F é", rest: ["_NEXTSEP_x", "y z"] })).toEqual({ id: "a/b %2F é", rest: ["x", "y z"] });
    expect(await call({ id: "_NEXTSEP_1", rest: [] })).toEqual({ id: "1" });
    expect(await call({ id: "1" })).toEqual({ id: "1" });
    // Next gives no params to a route without dynamic segments.
    expect(await get((_request, context) => Response.json(context.params === undefined))()).toBe(true);
  });
});

describe("response", () => {
  it("is parsed like over HTTP", async () => {
    const ErrLocked = defineError<{ by: string }>()("LOCKED", 423);
    const GET = defineHandler({
      query: z.object({ mode: z.string() }),
      errors: [ErrLocked],
      handler: async function call({ query, res }) {
        if (query.mode === "locked") throw ErrLocked.new({ by: "x" }, "Locked");
        res.status(201);
        res.headers.set("x-a", "b");
        return { at: new Date(0) };
      },
    });
    const { call } = client({ GET }, { input: "query" });
    const { data, status, headers } = await call.withMeta({ mode: "ok" });
    expect([data, status, headers.get("x-a")]).toEqual([{ at: "1970-01-01T00:00:00.000Z" }, 201, "b"]);
    expect(await call.safe({ mode: "locked" })).toMatchObject({ error: { code: "LOCKED", status: 423, data: { by: "x" }, operation: "call" } });
    expect(await call.safe()).toMatchObject({ error: { code: "VALIDATION_ERROR", status: 400 } });
  });

  it("has no headers that Next does not send", async () => {
    const init = { headers: { "content-length": "9", "content-encoding": "gzip", "content-type": "application/json" } };
    const { headers } = await get(() => new Response("1", init)).withMeta();
    expect(Object.fromEntries(headers)).toEqual({ "content-type": "application/json" });
  });

  it("may contain text chunks, which Next also sends", async () => {
    const body = () => new ReadableStream({ start(c) { c.enqueue('"é'); c.enqueue('b"'); c.close(); } });
    expect(await get(() => new Response(body()))()).toBe("éb");
  });

  it("may use the same memory for every chunk", async () => {
    const memory = new Uint8Array(2);
    const chunks = ["[1", ",2", ",3", "] "];
    const call = get(() => new Response(new ReadableStream({
      pull(controller) {
        const chunk = chunks.shift();
        if (!chunk) return controller.close();
        new TextEncoder().encodeInto(chunk, memory);
        controller.enqueue(memory);
      },
    }, { highWaterMark: 0 })));
    expect(await call()).toEqual([1, 2, 3]);
  });

  it("supports 204, streams, and files", async () => {
    expect(await get(() => new Response(null, { status: 204 }))()).toBeUndefined();

    const GET = defineStream({ handler: async function* call() { yield 1; yield 2; } });
    const values = [];
    for await (const value of client({ GET }, { kind: "stream" }).call.stream()) values.push(value);
    expect(values).toEqual([1, 2]);

    const file = defineFile({ handler: async function call() { return { filename: "a.txt", body: "text" }; } });
    const result = await client({ GET: file }, { kind: "file" }).call();
    expect([result.filename, await result.blob.text()]).toEqual(["a.txt", "text"]);
  });
});

describe("abort", () => {
  /** Never answers, and ignores its signal. */
  const hanging = () => {
    let request: NextRequest | undefined;
    let answer!: { resolve: (response: Response) => void; reject: (error: Error) => void };
    const call = get((received) => {
      request = received;
      return new Promise<Response>((resolve, reject) => (answer = { resolve, reject }));
    });
    return { call, answer: () => answer, started: () => vi.waitFor(() => expect(request).toBeDefined()), signal: () => request!.signal };
  };

  it("does not load the route if the signal is already aborted", async () => {
    const { call, load } = client({ GET: () => Response.json(1) });
    const reason = new Error("stop");
    expect(await rejection(call.safe(undefined, { signal: AbortSignal.abort(reason) }))).toBe(reason);
    expect(load).not.toHaveBeenCalled();
  });

  it("does not run the handler if it is aborted while the route loads", async () => {
    const GET = vi.fn();
    const controller = new AbortController();
    const { call } = client(async () => {
      controller.abort();
      return { GET };
    });
    expect(await rejection(call(undefined, { signal: controller.signal }))).toBe(controller.signal.reason);
    await sleep(5);
    expect(GET).not.toHaveBeenCalled();
  });

  it.each(["resolves", "rejects"])("rejects at once, also if the handler %s later", async (end) => {
    const { call, answer, started, signal } = hanging();
    const controller = new AbortController();
    const reason = new Error("stop");
    const result = rejection(call(undefined, { signal: controller.signal }));
    await started();
    expect(signal().aborted).toBe(false);
    controller.abort(reason);
    expect(signal().aborted).toBe(true);
    expect(await result).toBe(reason);

    const cancel = vi.fn();
    if (end === "resolves") answer().resolve(new Response(new ReadableStream({ cancel })));
    else answer().reject(new Error("late"));
    await sleep(5);
    if (end === "resolves") expect(cancel).toHaveBeenCalledOnce();
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });

  it("closes a response that is not read", async () => {
    let signal!: AbortSignal;
    const cancel = vi.fn();
    const call = get((request) => {
      signal = request.signal;
      return new Response(new ReadableStream({ cancel }), { status: 307 });
    });
    expect(await call.safe()).toMatchObject({ error: { code: "INVALID_RESPONSE", status: 307, operation: "call" } });
    expect(signal.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("reaches a handler that keeps only the signal", async () => {
    setFlagsFromString("--expose-gc");
    const collect = runInNewContext("gc") as () => void;
    let started = false;
    const aborted = vi.fn();
    const call = get(({ signal }) => {
      started = true;
      return new Promise(() => signal.addEventListener("abort", aborted));
    });
    const controller = new AbortController();
    const result = rejection(call(undefined, { signal: controller.signal }));
    await vi.waitFor(() => expect(started).toBe(true));
    for (let i = 0; i < 3; i++) {
      await sleep(5);
      collect();
    }
    controller.abort();
    await result;
    expect(aborted).toHaveBeenCalledOnce();
  });

  it.each(["json", "file"] as const)("rejects while the body of a %s response is read", async (kind) => {
    const cancel = vi.fn();
    let signal!: AbortSignal;
    const pull = vi.fn();
    const call = get((request) => {
      signal = request.signal;
      return new Response(new ReadableStream({ pull, cancel }), { headers: { "content-disposition": "attachment" } });
    }, { kind });
    const controller = new AbortController();
    const result = rejection(call(undefined, { signal: controller.signal }));
    await vi.waitFor(() => expect(pull).toHaveBeenCalled());
    controller.abort();
    expect(await result).toBe(controller.signal.reason);
    expect(signal.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("stops a body that is sent without a pause, and lets other work run meanwhile", async () => {
    let received: AbortSignal | undefined;
    let left = 200_000;
    const call = get((request) => {
      received = request.signal;
      return new Response(
        new ReadableStream({
          pull: (controller) => (left-- > 0 ? controller.enqueue(new Uint8Array(1000)) : controller.close()),
        }),
      );
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    expect(await rejection(call(undefined, { signal: controller.signal }))).toMatchObject({ name: "AbortError" });
    expect(received!.aborted).toBe(true);
    expect(left).toBeGreaterThan(0);
  });

  it("does not reach the handler after the response was read", async () => {
    for (const body of ["1", null]) {
      let signal!: AbortSignal;
      const call = get((request) => {
        signal = request.signal;
        return new Response(body, { status: body ? 200 : 204 });
      });
      const controller = new AbortController();
      await call(undefined, { signal: controller.signal });
      controller.abort();
      expect(signal.aborted).toBe(false);
    }
  });

  it("stops a stream when the iteration ends", async () => {
    const stopped = vi.fn();
    let signal!: AbortSignal;
    const GET = defineStream({
      handler: async function* call(input) {
        signal = input.signal;
        try {
          yield 1;
          await new Promise((resolve) => signal.addEventListener("abort", resolve));
        } finally {
          stopped();
        }
      },
    });
    const { call } = client({ GET }, { kind: "stream" });
    for await (const value of call.stream()) {
      expect(value).toBe(1);
      break;
    }
    expect(signal.aborted).toBe(true);
    await vi.waitFor(() => expect(stopped).toHaveBeenCalledOnce());

    const controller = new AbortController();
    const iterator = call.stream(undefined, { signal: controller.signal })[Symbol.asyncIterator]();
    await iterator.next();
    const pending = rejection(iterator.next());
    controller.abort();
    expect(await pending).toBe(controller.signal.reason);
    await vi.waitFor(() => expect(stopped).toHaveBeenCalledTimes(2));
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });
});

describe("errors", () => {
  const internal = { code: "INTERNAL_SERVER_ERROR", status: 500, message: "Internal server error", data: undefined };

  it.each<[string, () => unknown]>([
    ["an error", () => { throw new Error("secret"); }],
    ["a rejection", async () => { throw new Error("secret"); }],
    ["a value", () => { throw "secret"; }],
    ["a domain error", () => { throw ErrNotFound.new("secret"); }],
    ["a redirect as the cause", () => {
      try {
        redirect("/secret");
      } catch (cause) {
        throw new Error("secret", { cause });
      }
    }],
    ["no response", () => ({ secret: 1 })],
  ])("hides %s outside of defineHandler", async (_name, handler) => {
    const { error } = await get(handler as Handler).safe();
    expect(error).toMatchObject(internal);
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify([error, error.message])).not.toContain("secret");
    expect(log).toHaveBeenCalledOnce();

    vi.stubEnv("NODE_ENV", "development");
    expect((await get(handler as Handler).safe()).error.message).not.toBe(internal.message);
  });

  it("hides why a route could not be loaded", async () => {
    const { call } = client(async () => { throw new Error("secret"); });
    expect((await call.safe()).error).toMatchObject(internal);
    expect(log).toHaveBeenCalledOnce();
  });

  it("passes internal errors to the listener of onInternalError, once", async () => {
    const boom = new Error("boom");
    const fail = async () => { throw boom; };
    const listener = vi.fn();
    onInternalError(listener);
    try {
      const routes = [
        { POST: defineHandler({ handler: fail }) },
        { POST: defineHandler({ before: fail, handler: async function run() {} }) },
        { POST: fail },
        fail,
      ];
      for (const route of routes) {
        listener.mockClear();
        const { call } = client(route, { method: "POST" });
        expect((await call.safe()).error).toMatchObject(internal);
        expect(listener).toHaveBeenCalledOnce();
        const [error, request] = listener.mock.calls[0]!;
        expect(error).toBe(boom);
        expect(request).toBeInstanceOf(NextRequest);
        expect(request.method).toBe("POST");
        expect(request.cookies.get("session")?.value).toBe("abc");
      }
      listener.mockClear();
      await get(defineHandler({ handler: async function run() { throw ErrNotFound.new("No"); } })).safe();
      expect(listener).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(globalThis, Symbol.for("next-go-bridge.onInternalError"));
    }
  });

  it("hides why a body failed", async () => {
    let pulls = 0;
    const body = () =>
      new ReadableStream({
        pull(controller) {
          if (pulls++ % 2 === 0) controller.enqueue(new TextEncoder().encode("a"));
          else controller.error(new Error("secret"));
        },
      });
    for (const kind of ["json", "file"] as const) {
      const call = get(() => new Response(body(), { headers: { "content-disposition": "attachment" } }), { kind });
      const { error } = await call.safe();
      expect(error).toMatchObject({ code: "NETWORK_ERROR", status: 200 });
      expect(error.cause).toEqual(new TypeError("terminated"));
      expect(error.cause.cause).toBeUndefined();
    }
    expect(log).toHaveBeenCalledTimes(2);

    const call = get(() => new Response(body(), { headers: { "content-type": "text/event-stream" } }), { kind: "stream" });
    const error = await rejection(call.stream()[Symbol.asyncIterator]().next());
    expect(error).toMatchObject({ code: "STREAM_TRUNCATED", cause: new TypeError("terminated") });
  });

  it("turns redirect() into INVALID_RESPONSE", async () => {
    const outside = get(() => redirect("/login?a=1;b"));
    const inside = client({ GET: defineHandler({ handler: async function call() { redirect("/login"); } }) }).call;
    for (const call of [outside, inside]) {
      expect((await call.safe()).error).toMatchObject({ code: "INVALID_RESPONSE", status: 307, message: expect.stringContaining("a redirect") });
    }
    const form = client({ POST: () => redirect("/") }, { method: "POST", input: "form" }).call;
    expect((await form.safe()).error).toMatchObject({ code: "INVALID_RESPONSE", status: 303 });
    expect(log).not.toHaveBeenCalled();
  });

  it("answers notFound() and forbidden() like Next, without a body", async () => {
    vi.stubEnv("__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS", "true");
    for (const [thrower, status] of [[notFound, 404], [forbidden, 403]] as const) {
      expect((await get(() => thrower()).safe()).error).toMatchObject({ code: "INVALID_RESPONSE", status });
    }
    const GET = defineHandler({ handler: async function call() { notFound(); } });
    expect((await client({ GET }).call.safe()).error).toMatchObject({ code: "NOT_FOUND", status: 404 });
  });

  it("passes on the errors that stop a prerender", async () => {
    const { DynamicServerError } = await import("next/dist/client/components/hooks-server-context.js");
    const dynamic = new DynamicServerError("cookies");
    const wrapped = new Error("wrapped", { cause: dynamic });
    expect(await rejection(get(() => { throw dynamic; }).safe())).toBe(dynamic);
    // The client itself unwraps it, like `unstable_rethrow` does everywhere.
    expect(await rejection(get(() => { throw wrapped; }).safe())).toBe(dynamic);

    next.connection.mockImplementation(() => { throw dynamic; });
    const { call, load } = client({ GET: () => Response.json(1) });
    expect(await rejection(call.safe(undefined, { forward: false }))).toBe(dynamic);
    expect(load).not.toHaveBeenCalled();
    expect(server.requests).toEqual([]);
  });
});

describe("HTTP instead", () => {
  const GET = vi.fn(() => Response.json("direct"));

  it("is used for operations that are not in the table", async () => {
    const manifest = manifestOf({ other: {}, constructor: {} });
    const api: any = createServerClient(manifest, { direct: {} });
    expect(await api.other()).toBe("http");
    expect(await api.constructor()).toBe("http");
    expect(await client({ POST: GET }).call()).toBe("http");
    expect(next.connection).toHaveBeenCalledOnce();
  });

  it("is used for the cache of fetch", async () => {
    const { call, load } = client({ GET });
    for (const options of [{ cache: "force-cache" }, { cache: "no-cache" }, { next: { revalidate: 60 } }, { cache: "no-store", next: { tags: ["a"] } }]) {
      expect(await call(undefined, { forward: false, ...options })).toBe("http");
    }
    expect(load).not.toHaveBeenCalled();
    expect(await call(undefined, { cache: "no-store" })).toBe("direct");
    expect(await call(undefined, { forward: false })).toBe("direct");
  });

  it.each<[object, string]>([
    [{ runtime: "edge" }, "http"],
    [{ runtime: "experimental-edge" }, "http"],
    [{ runtime: "nodejs" }, "direct"],
    [{ dynamic: "force-static" }, "http"],
    [{ dynamic: "error" }, "http"],
    [{ dynamic: "force-dynamic" }, "direct"],
    [{ dynamic: "auto" }, "direct"],
    [{ revalidate: 60 }, "http"],
    [{ revalidate: false }, "http"],
    [{ revalidate: 0 }, "direct"],
    [{ generateStaticParams: () => [] }, "http"],
  ])("depends on the config of the route: %o", async (config, expected) => {
    expect(await client({ GET, ...config }).call()).toBe(expected);
  });

  it("is used for other methods only if Next changes their request", async () => {
    const op = { method: "POST" } as const;
    expect(await client({ POST: GET, revalidate: 60 }, op).call()).toBe("direct");
    expect(await client({ POST: GET, dynamic: "force-static" }, op).call()).toBe("http");
  });

  it("is used in the Edge runtime, which cannot load every route", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    const { call, load } = client({ GET });
    expect(await call()).toBe("http");
    expect(load).not.toHaveBeenCalled();
  });

  it("is used where request APIs do not work", async () => {
    const { call, load } = client({ GET });
    next.connection.mockImplementation(() => { throw new Error("used `connection()` inside `after()`"); });
    expect(await call(undefined, { forward: false })).toBe("http");

    // A page with `dynamic = "force-static"`.
    next.connection.mockImplementation(async () => {});
    next.headers.mockImplementation(async () => new Headers());
    expect(await call(undefined, { forward: false })).toBe("http");

    // "use cache"
    next.cacheTag.mockImplementation(() => {});
    next.connection.mockClear();
    expect(await call(undefined, { forward: false })).toBe("http");
    expect(next.connection).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });
});

describe("calls in a handler that was called directly", () => {
  const received = () => Response.json(null);
  /** `outer` runs `run(api)`, and `inner` remembers its request. */
  function nested(run: (api: any) => unknown, outer: Partial<ManifestOperation> = {}) {
    const inner = vi.fn(received);
    const operations = { outer, inner: { segments: ["api", "inner"] }, http: { segments: ["api", "http"] } };
    const api: any = createServerClient(manifestOf(operations), {
      direct: {
        outer: async () => ({ GET: async () => run(api) }),
        inner: async () => ({ GET: inner }),
      },
    });
    const seen = () => (inner.mock.calls as unknown as [NextRequest][]).map(([{ headers }]) => [headers.get("cookie"), headers.get("authorization")]);
    return { api, seen };
  }

  it("forward the request of the handler, not the one of the page", async () => {
    const { api, seen } = nested(async (api) => {
      await api.inner();
      return Response.json(await api.http());
    });
    await api.outer();
    await api.outer(undefined, { forward: false });
    await api.outer(undefined, { headers: { cookie: "s=explicit", authorization: "svc" } });
    const expected = [["session=abc", "Bearer t"], [null, null], ["s=explicit", "svc"]];
    expect(seen()).toEqual(expected);
    expect(server.requests.map(({ headers }) => [headers.cookie ?? null, headers.authorization ?? null])).toEqual(expected);
    // Outside of the handler, nothing has changed.
    await api.inner();
    expect(seen().at(-1)).toEqual(expected[0]);
  });

  it("do so in streams, and in bodies that are produced later", async () => {
    const stream = nested((api) =>
      defineStream({
        handler: async function* watch() {
          for (let i = 0; i < 3; i++) yield await api.inner();
        },
      })(new NextRequest("http://localhost"), { params: Promise.resolve({}) }), { kind: "stream" });
    for await (const _ of stream.api.outer.stream(undefined, { forward: false }));
    expect(stream.seen()).toEqual([[null, null], [null, null], [null, null]]);

    const body = nested((api) => {
      let left = 2;
      return new Response(new ReadableStream({
        async pull(controller) {
          await api.inner();
          controller.enqueue(new TextEncoder().encode(left === 2 ? "[" : "]"));
          if (--left === 0) controller.close();
        },
      }, { highWaterMark: 0 }));
    });
    expect(await body.api.outer(undefined, { forward: false })).toEqual([]);
    expect(body.seen()).toEqual([[null, null], [null, null]]);
  });

  it("set cookies on the response of the handler", async () => {
    server.handle = (response) => {
      response.setHeader("set-cookie", ["user=a%20b; Path=/; HttpOnly", "own=inner"]);
      json(response, 200, null);
    };
    const { api, seen } = nested(async (api) => {
      await api.http();
      await api.inner();
      return Response.json(1, { headers: { "set-cookie": "own=outer" } });
    });
    const { headers } = await api.outer.withMeta(undefined, { forward: false });
    expect(headers.getSetCookie()).toEqual(["own=outer", "user=a%20b; Path=/; HttpOnly"]);
    expect(seen()).toEqual([["user=a%20b; own=inner", null]]);
    expect(setCookie).not.toHaveBeenCalled();

    await api.outer();
    expect(setCookie.mock.calls).toMatchObject([["own", "outer", {}], ["user", "a b", { httpOnly: true }]]);
  });

  it("still fail where Next does not allow request data", async () => {
    const { api } = nested(async (api) => {
      next.headers.mockImplementation(() => { throw new Error('used `headers()` inside "use cache"'); });
      return Response.json((await rejection(api.inner())).message);
    });
    expect(await api.outer()).toContain("use cache");
  });
});

describe("cookies", () => {
  it("applies them, and the next call sends them", async () => {
    setCookie.mockImplementation((name: string, value: string) => void stored.push({ name, value }));
    const GET = defineHandler({
      handler: async function call({ request, res }) {
        res.setCookie("user", "a b", { httpOnly: true });
        return request.cookies.get("user")?.value ?? null;
      },
    });
    const { call } = client({ GET });
    expect(await call()).toBeNull();
    expect(setCookie.mock.calls[0]).toMatchObject(["user", "a b", { httpOnly: true }]);
    expect(await call()).toBe("a b");
  });

  it("warns while a Server Component renders", async () => {
    setCookie.mockImplementation(() => { throw new Error("Cookies can only be modified in a Server Action"); });
    const call = get(() => Response.json(1, { headers: { "set-cookie": "a=1" } }));
    expect(await call()).toBe(1);
    expect(warn.mock.calls[0]?.[0]).toMatch(/call set cookies \(a\).*Server Action/);
  });
});
