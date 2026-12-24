import { AsyncLocalStorage } from "node:async_hooks";
import { cacheTag } from "next/cache";
import { headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { connection, NextRequest, NextResponse } from "next/server";
import type { OpMeta } from "../codegen/ir";
import { DomainError, serializeError } from "../server/errors";
import { orAborted } from "./client";
import type { BridgeRequest } from "./request";

type RouteModule = Record<string, unknown>;

export type DirectCall = {
  request: Request;
  /** The URL that the handler sees. Next removes `basePath` from it. */
  url: string;
  /** The path parameters as Next would give them to the handler. */
  params: BridgeRequest["params"];
  /** The signal of the caller. `request.signal` only follows it, and may be garbage collected. */
  signal: AbortSignal | undefined;
  /** Imports the `route.ts` module. */
  load: () => Promise<object>;
  /** Sends the request over HTTP instead. Used where the handler could not behave as it does there. */
  viaHttp: () => Promise<Response>;
};

type Cookie = ReturnType<NextResponse["cookies"]["getAll"]>[number];

/** Request data for the calls that a handler makes, in place of `headers()` and `cookies()` from Next. */
export type HandlerContext = {
  headers: Headers;
  cookies: { getAll: () => Cookie[]; set: (name: string, value: string, attributes: Partial<Cookie>) => unknown };
};

const KEY = Symbol.for("next-go-bridge.direct");
const shared = globalThis as typeof globalThis & { [KEY]?: AsyncLocalStorage<HandlerContext> };
/** Shared, because a bundler may include this module more than once. */
const contexts = (shared[KEY] ??= new AsyncLocalStorage());

/**
 * Set while a handler runs that was called directly. The functions of Next still belong to the page then:
 * they would give the cookies of the visitor to a handler that was called with `forward: false`.
 */
export const handlerContext = (): HandlerContext | undefined => contexts.getStore();

/**
 * Calls the function that `route.ts` exports, without HTTP. The caller sees what it would see over HTTP,
 * also when the call is aborted or the handler throws.
 */
export function callDirect(op: OpMeta, call: DirectCall): Promise<Response> {
  const { signal, load, viaHttp } = call;
  // A handler may ignore its signal, but `fetch` would reject at once.
  return orAborted(signal ?? null, async () => {
    if (!(await isRequestTime())) return viaHttp();
    signal?.throwIfAborted();

    let route: RouteModule;
    try {
      route = (await load()) as RouteModule;
    } catch (error) {
      // Without the body, which nobody has read.
      const { method } = call.request;
      return thrownResponse(op, error, new NextRequest(call.url, { method, headers: withServerHeaders(call.request) }));
    }
    signal?.throwIfAborted();
    // For a method that is missing, Next has its own answer.
    if (typeof route[op.method] !== "function" || needsHttp(route, op.method)) return viaHttp();
    return runHandler(op, call, route[op.method] as Handler);
  });
}

type Handler = (request: NextRequest, context: { params: Promise<BridgeRequest["params"]> | undefined }) => unknown;

/**
 * Makes the page dynamic, like `fetch` with `no-store`. During a prerender this throws or never
 * resolves. Returns false in the other places where a handler could not use the APIs of Next.
 */
async function isRequestTime(): Promise<boolean> {
  // There `connection()` would fail the whole page, even if its error is caught.
  if (isInsideUseCache()) return false;
  try {
    await connection();
  } catch (error) {
    unstable_rethrow(error);
    // For example in `unstable_cache`, in `after()` of a page, or outside of a request.
    return false;
  }
  // `dynamic = "force-static"` turns `connection()` off, and hides all headers. A real request has some.
  return !(await headers()).keys().next().done;
}

function isInsideUseCache(): boolean {
  try {
    // Without tags it does nothing, but it throws outside of "use cache".
    cacheTag();
    return true;
  } catch {
    return false;
  }
}

/** Routes that do not simply run in this process when a request arrives. */
function needsHttp({ runtime, dynamic, revalidate, generateStaticParams }: RouteModule, method: string): boolean {
  if (runtime === "edge" || runtime === "experimental-edge") return true;
  // For every method: Next also hides the headers and the query from these handlers.
  if (dynamic === "force-static" || dynamic === "error") return true;
  // The same conditions as `isStaticGenEnabled` in Next.
  const isStatic = (revalidate !== undefined && revalidate !== 0) || typeof generateStaticParams === "function";
  return method === "GET" && isStatic;
}

async function runHandler(op: OpMeta, { request, url, params, signal }: DirectCall, handler: Handler): Promise<Response> {
  const connection = new AbortController();
  const nextRequest = new NextRequest(url, {
    method: request.method,
    headers: withServerHeaders(request),
    body: request.body,
    signal: connection.signal,
  });
  // The signal of a Request is a copy, which stops working once the Request is garbage collected.
  Object.defineProperty(nextRequest, "signal", { value: connection.signal });

  const onAbort = () => connection.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const finish = () => signal?.removeEventListener("abort", onAbort);

  try {
    const isDynamic = op.segments.some((segment) => typeof segment !== "string");
    // Next also adds the cookies that were set with `cookies().set` to the response of a route.
    const cookieResponse = new NextResponse(null);
    const changed = cookieResponse.cookies;
    const context: HandlerContext = {
      headers: nextRequest.headers,
      cookies: {
        getAll: () => [...nextRequest.cookies.getAll().filter(({ name }) => !changed.has(name)), ...changed.getAll()],
        set: (name, value, attributes) => changed.set(name, value, attributes),
      },
    };
    const response = await contexts.run(context, () =>
      handler(nextRequest, { params: isDynamic ? Promise.resolve(params) : undefined }),
    );
    if (!(response instanceof Response)) throw new TypeError(`The handler of ${op.id} did not return a Response`);
    const headers = new Headers(response.headers);
    // Those of the handler win.
    const own = headers.getSetCookie().map(cookieName);
    for (const cookie of cookieResponse.headers.getSetCookie()) {
      if (!own.includes(cookieName(cookie))) headers.append("set-cookie", cookie);
    }
    return deliver(op, response, headers, context, connection, signal, finish);
  } catch (error) {
    finish();
    return thrownResponse(op, error, nextRequest);
  }
}

const cookieName = (header: string) => header.split("=", 1)[0]!.trim();

/** Adds the headers that `fetch` and Next would add, except for those about the connection. */
function withServerHeaders({ url, headers: sent }: Request): Headers {
  const { host, port, protocol } = new URL(url);
  const result = new Headers(sent);
  // `fetch` ignores it too. A handler compares it with `Origin`.
  result.set("host", host);
  const defaults = {
    accept: "*/*",
    "accept-language": "*",
    "sec-fetch-mode": "cors",
    "user-agent": "node",
    "x-forwarded-host": host,
    "x-forwarded-port": port || (protocol === "https:" ? "443" : "80"),
    "x-forwarded-proto": protocol.slice(0, -1),
    "x-forwarded-for": "127.0.0.1",
  };
  for (const [name, value] of Object.entries(defaults)) if (!result.has(name)) result.set(name, value);
  return result;
}

/** How long a body may be read before other work in the server gets its turn. */
const MAX_BUSY_MS = 5;

/** `setImmediate` is much faster, but the Edge runtime does not have it. */
const nextTurn = () =>
  new Promise<void>((resolve) => void (typeof setImmediate === "function" ? setImmediate(resolve) : setTimeout(resolve, 0)));

/**
 * Connects the body to the caller: when one side stops, so does the other. `finish` is called at the
 * end of the body, because an abort after that must not reach the handler.
 */
function deliver(
  op: OpMeta,
  response: Response,
  responseHeaders: Headers,
  context: HandlerContext,
  connection: AbortController,
  signal: AbortSignal | undefined,
  finish: () => void,
): Response {
  // Next does not send these either.
  for (const name of ["content-length", "content-encoding", "transfer-encoding"]) responseHeaders.delete(name);
  const init = { status: response.status, headers: responseHeaders };
  if (!response.body) {
    finish();
    return new Response(null, init);
  }

  let resumed = performance.now();
  const reader = (response.body as ReadableStream<Uint8Array<ArrayBuffer> | string>).getReader();
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      start(controller) {
        const stop = () => {
          // Has no effect if the caller canceled the body.
          controller.error(signal?.reason);
          // Not awaited: the source may never settle it.
          contexts.run(context, () => reader.cancel()).catch(() => {});
        };
        if (connection.signal.aborted) stop();
        else connection.signal.addEventListener("abort", stop, { once: true });
      },
      async pull(controller) {
        try {
          // A body that is always ready would be read without a break. Until its end, no signal could stop
          // it, and no other request would be answered.
          if (performance.now() - resumed > MAX_BUSY_MS) {
            await nextTurn();
            resumed = performance.now();
          }
          if (connection.signal.aborted) return;
          // The handler may produce the body now, and make calls for it.
          const { done, value } = await contexts.run(context, () => reader.read());
          if (connection.signal.aborted) return;
          // Next also sends text, although a Response should only have bytes.
          // A copy, because the handler may use the memory again for the next chunk.
          if (!done) return controller.enqueue(typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value));
          finish();
          controller.close();
        } catch (error) {
          if (connection.signal.aborted) return;
          finish();
          console.error(`[next-bridge] The response of ${op.id} could not be sent completely`, error);
          // What `fetch` reports for a lost connection. The original error may contain internal details.
          controller.error(new TypeError("terminated"));
        }
      },
      cancel() {
        finish();
        connection.abort();
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(body, init);
}

/** The response for an error that was thrown outside of `defineHandler`. */
function thrownResponse(op: OpMeta, error: unknown, request: NextRequest): Response {
  const status = routerStatus(op, error);
  if (status) return new Response(null, { status });

  try {
    unstable_rethrow(error);
  } catch (inner) {
    // It also finds a `cause`. Next itself ignores a `redirect()` there, so that is a normal error.
    if (!routerStatus(op, inner)) throw error;
  }

  // Only `defineHandler` sends domain errors to the caller.
  const internal = error instanceof DomainError ? new Error(error.message, { cause: error }) : error;
  const { status: code, json } = serializeError(internal, [], request);
  return new Response(json, { status: code, headers: { "content-type": "application/json" } });
}

/** The status that Next sends, without a body, for `redirect()`, `notFound()`, and similar functions. */
function routerStatus(op: OpMeta, error: unknown): number | undefined {
  const digest = (error as { digest?: unknown } | null | undefined)?.digest;
  if (typeof digest !== "string") return undefined;
  const redirect = /^NEXT_REDIRECT;.*;(30[378]);$/s.exec(digest)?.[1];
  // Next takes a form for a possible Server Action, and answers those with 303.
  if (redirect) return op.input === "form" && op.method === "POST" ? 303 : Number(redirect);
  return Number(/^NEXT_HTTP_ERROR_FALLBACK;(40[134])$/.exec(digest)?.[1]) || undefined;
}
