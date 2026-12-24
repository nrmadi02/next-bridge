import "server-only";
import { cookies, headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import type { DirectRoutes, Manifest, OpMeta } from "../codegen/ir";
import { buildClient } from "./client";
import { callDirect, handlerContext } from "./direct";
import { fail } from "./request";
import type { Client, ServerCallOptions } from "./types";

export type { DirectRoutes } from "../codegen/ir";
export { BridgeError } from "./errors";
export type { BuiltInErrors, ValidationIssue } from "./errors";
export type { Client, FileDownload, InferError, InferInput, InferOutput, Result, ServerCallOptions, WithMeta } from "./types";

const FORWARDED_HEADERS = ["cookie", "authorization", "x-request-id", "accept-language"];

export type ServerClientOptions = {
  /** Defaults to `NEXT_BRIDGE_URL`, then to `http://127.0.0.1:$PORT`. */
  baseUrl?: string;
  /**
   * From the generated file manifest.direct.ts. Operations in `route.ts` files are then called without
   * HTTP. This skips proxy.ts, and the redirects, rewrites, and headers of next.config, so every handler
   * must check by itself who may call it.
   */
  direct?: DirectRoutes | undefined;
};

/** Client for Server Components, Server Actions, and Route Handlers. */
export function createServerClient<Api>(
  manifest: Manifest<Api>,
  { baseUrl, direct }: ServerClientOptions = {},
): Client<Api, ServerCallOptions> {
  return buildClient(manifest, async (op, options: ServerCallOptions | undefined, { path, params }) => {
    const { forward = true, cache, next, signal } = options ?? {};
    if (forward && (next || (cache && cache !== "no-store"))) {
      throw fail(op, '"cache" and "next" need `forward: false`, so user data is never shared');
    }
    const base = resolveBaseUrl(baseUrl);

    const requestHeaders = new Headers(options?.headers);
    if (forward) {
      const page = await headers(); // Also in a handler that was called directly: it throws in "use cache".
      const incoming = handlerContext()?.headers ?? page;
      for (const name of FORWARDED_HEADERS) {
        const value = name === "cookie" ? await currentCookies(incoming.get(name)) : incoming.get(name);
        if (value !== null && !requestHeaders.has(name)) requestHeaders.set(name, value);
      }
    }

    // Next ignores both `no-store` and `next.revalidate` if they conflict, so send only one.
    const cacheMode = cache ?? (next ? undefined : "no-store");
    const init: RequestInit = { redirect: "manual", ...(cacheMode && { cache: cacheMode }) };

    const viaHttp = (request: Request) => {
      // React shares identical GET requests within a render unless `init` has a signal. A signal
      // inside the Request is not seen, and aborting one call would then abort the others.
      // Streams always have their own signal, because a shared response would never be closed.
      const extra = { ...(next && { next }), ...(signal && { signal }) };
      return request.method === "GET"
        ? fetch(request.url, { ...init, headers: request.headers, ...extra })
        : fetch(request, extra);
    };
    // The cache belongs to `fetch`.
    // Not from the Edge runtime: a route for Node.js could not be loaded there.
    const load = process.env.NEXT_RUNTIME !== "edge" && direct && !next && cacheMode === "no-store" && Object.hasOwn(direct, op.id) ? direct[op.id] : undefined;

    return {
      resolve: (path) => base + path,
      headers: requestHeaders,
      init,
      transport: (_op, request) => {
        if (!load) return viaHttp(request);
        const url = new URL(path.slice(manifest.basePath.length), base).href;
        return callDirect(op, { request, url, params, signal, load, viaHttp: () => viaHttp(request) });
      },
      onResponse: (response) => applySetCookie(op, response, forward),
      rethrow: unstable_rethrow,
      networkHint:
        process.env.NEXT_PHASE === "phase-production-build"
          ? "The app's own server is not running during `next build`. Render this page at request " +
            "time, or set NEXT_BRIDGE_URL to a server that is running"
          : undefined,
    };
  });
}

/** Never uses the `Host` header: a forged one would send the user's cookies to another server. */
function resolveBaseUrl(option: string | undefined): string {
  let value = option || process.env.NEXT_BRIDGE_URL;
  if (!value) {
    // The app is not running during a build. Another server may be, such as `next dev`, and its data
    // would end up in the static pages. `fetch` refuses port 1 without connecting, but only after Next
    // had the chance to make the page dynamic.
    const port = process.env.NEXT_PHASE === "phase-production-build" ? "1" : process.env.PORT || "3000";
    value = `http://127.0.0.1:${port}`;
  }
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (!url || !/^https?:$/.test(url.protocol)) {
    throw new TypeError(`next-bridge: the base URL must be an http(s) URL, got "${value}"`);
  }
  return url.origin + url.pathname.replace(/\/+$/, "");
}

/**
 * The `Cookie` header with the changes made since the request arrived, for example by a login earlier
 * in the same Server Action. Unchanged cookies are sent as received, because Next would encode them.
 */
async function currentCookies(header: string | null): Promise<string | null> {
  const pairs = (header ?? "").split(/; */).filter(Boolean);
  // The same rules as in Next: the last value wins, and one that cannot be decoded is left out.
  const received = new Map<string, string>();
  for (const pair of pairs) {
    try {
      received.set(nameOf(pair), pair.includes("=") ? decodeURIComponent(pair.slice(pair.indexOf("=") + 1)) : "true");
    } catch {}
  }

  const current = new Map<string, string>();
  const deleted = new Set<string>();
  // Cookies that were changed also have their attributes. A deleted cookie is one that has expired.
  for (const cookie of (handlerContext()?.cookies ?? (await cookies())).getAll() as { name: string; value: string; expires?: Date; maxAge?: number }[]) {
    const isDeleted = cookie.maxAge === 0 || (cookie.expires && cookie.expires.getTime() <= Date.now());
    if (isDeleted) deleted.add(cookie.name);
    else current.set(cookie.name, cookie.value);
  }

  const changed = [...current].filter(([name, value]) => received.get(name) !== value);
  return (
    [
      ...pairs.filter((pair) => {
        const name = nameOf(pair);
        return !deleted.has(name) && received.get(name) === current.get(name);
      }),
      ...changed.map(([name, value]) => `${name}=${encodeURIComponent(value)}`),
    ].join("; ") || null
  );
}

const nameOf = (pair: string) => pair.split("=", 1)[0]!;

async function applySetCookie(op: OpMeta, response: Response, forward: boolean): Promise<void> {
  const received = response.headers.getSetCookie().map(parseSetCookie).filter((cookie) => cookie.name);
  if (received.length === 0) return;

  let reason = "because of `forward: false`";
  if (forward) {
    const store = handlerContext()?.cookies ?? (await cookies());
    try {
      for (const { name, value, attributes } of received) store.set(name, value, attributes);
      return;
    } catch {
      reason =
        "because cookies cannot be changed while a Server Component renders. " +
        "Call it from a Server Action or a Route Handler";
    }
  }
  if (process.env.NODE_ENV !== "production") {
    const names = received.map((cookie) => cookie.name).join(", ");
    console.warn(`next-bridge: ${op.id} set cookies (${names}) that were ignored, ${reason}.`);
  }
}

type CookieAttributes = {
  path?: string;
  domain?: string;
  expires?: Date;
  maxAge?: number;
  httpOnly?: boolean;
  secure?: boolean;
  partitioned?: boolean;
  sameSite?: "lax" | "strict" | "none";
  priority?: "low" | "medium" | "high";
};

function parseSetCookie(header: string) {
  const [pair = "", ...parts] = header.split(";");
  // Browsers read a pair without "=" as a value without a name.
  const [name, raw] = pair.includes("=") ? splitPair(pair) : ["", pair];
  const attributes: CookieAttributes = {};
  for (const part of parts) {
    const [key, value] = splitPair(part);
    const lower = value.toLowerCase();
    switch (key.toLowerCase()) {
      case "path":
        if (value.startsWith("/")) attributes.path = value;
        break;
      case "domain":
        if (value) attributes.domain = value;
        break;
      case "expires": {
        const date = new Date(value);
        if (!Number.isNaN(date.getTime())) attributes.expires = date;
        break;
      }
      case "max-age":
        if (/^-?\d+$/.test(value)) attributes.maxAge = Number(value);
        break;
      case "httponly":
        attributes.httpOnly = true;
        break;
      case "secure":
        attributes.secure = true;
        break;
      case "partitioned":
        attributes.partitioned = true;
        break;
      case "samesite":
        if (lower === "lax" || lower === "strict" || lower === "none") attributes.sameSite = lower;
        break;
      case "priority":
        if (lower === "low" || lower === "medium" || lower === "high") attributes.priority = lower;
        break;
    }
  }
  return { name, value: decode(raw), attributes };
}

function splitPair(pair: string): [string, string] {
  const at = pair.indexOf("=");
  return at < 0 ? [pair.trim(), ""] : [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
}

/** `cookies().set` encodes the value, so an already encoded one must be decoded first. */
function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
