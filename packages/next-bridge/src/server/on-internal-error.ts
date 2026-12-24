import type { NextRequest } from "next/server";

type Listener = (error: unknown, request: NextRequest) => unknown;

const KEY = Symbol.for("next-go-bridge.onInternalError");
/** Next.js bundles `instrumentation.ts` apart from the routes, so they do not share the variables of a module. */
const shared = globalThis as typeof globalThis & { [KEY]?: Listener };

/**
 * Calls `listener` for every error that is logged as an internal error, for example to send it to an
 * error tracker. Next.js does not see these errors, so its `onRequestError` is not called for them.
 *
 * ```ts
 * // instrumentation.ts
 * export async function register() {
 *   if (process.env.NEXT_RUNTIME === "edge") return;
 *   const { onInternalError } = await import("next-go-bridge/server");
 *   onInternalError((error, request) => report(error, { url: request.url }));
 * }
 * ```
 *
 * This includes errors after a stream or a file has started, but not errors that the caller can handle,
 * nor a caller that leaves. The body of `request` may have been read. The response does not wait for the
 * listener. There is only one: another call replaces it.
 */
export function onInternalError(listener: Listener): void {
  shared[KEY] = listener;
}

/** Logs an internal error, and passes it to the listener. Never throws. */
export function reportInternalError(message: string, error: unknown, request: NextRequest): void {
  console.error(`[next-bridge] ${message}`, error);
  const listener = shared[KEY];
  if (!listener) return;

  const onFailure = (cause: unknown) => console.error("[next-bridge] The listener of onInternalError failed", cause);
  try {
    Promise.resolve(listener(error, request)).catch(onFailure);
  } catch (cause) {
    onFailure(cause);
  }
}
