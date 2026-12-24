import type { NextRequest } from "next/server";
import type { HandlerResponse } from "./response";
import type { GuardCheck, GuardFunction, GuardResult } from "./types";

type Call = { res: HandlerResponse; results: Map<object, Promise<unknown>> };

/** The running call of `defineHandler`, `defineStream`, or `defineFile` that a request belongs to. */
const calls = new WeakMap<Request, Call>();

/**
 * Creates a guard: a function that checks who the caller is. The `before` option runs it before the input
 * is read, and the handler calls it to get its result. To reject the request, throw an error.
 *
 * ```ts
 * export const requireUser = defineGuard(async (request) => {
 *   const user = await findUser(request.cookies.get("session")?.value);
 *   if (!user) throw ErrUnauthorized.new("Sign in first");
 *   return user;
 * });
 *
 * export const POST = defineHandler({
 *   before: requireUser,
 *   body: createBody,
 *   handler: async function create({ request, body }) {
 *     const user = await requireUser(request); // The same result, without another lookup.
 *     return addNote(user, body.text);
 *   },
 * });
 * ```
 *
 * Do not forget the `await`, neither in the handler nor in a guard that calls another one. Without it, the
 * call rejects nobody, and Next.js only logs an `unhandledRejection`.
 *
 * The check runs at most once per request, also if other guards call this one. An empty result, such as
 * `null` or `false`, becomes `INTERNAL_SERVER_ERROR`. Return `true` if there is no user. Do not read the
 * body of the request: it would be missing in the handler.
 */
export function defineGuard<T extends GuardResult>(check: GuardFunction<T> & GuardCheck<T>): (request: NextRequest) => Promise<T> {
  const key = {};
  return (request) => {
    const call = calls.get(request);
    if (!call) {
      return Promise.reject(
        new TypeError("A guard can only be called with the request that defineHandler, defineStream, or defineFile received"),
      );
    }
    let result = call.results.get(key) as Promise<T> | undefined;
    if (!result) {
      result = runGuard(check, request, call.res);
      call.results.set(key, result);
    }
    return result;
  };
}

/** Connects `request` to `res`, so that guards can be called with the request alone. */
export function startCall(request: NextRequest, res: HandlerResponse): void {
  calls.set(request, { res, results: new Map() });
}

/** The types reject most of these results too, but not for a guard that is written in JavaScript or uses `any`. */
export async function runGuard<T>(check: GuardFunction<T>, request: NextRequest, res: HandlerResponse): Promise<T> {
  const result = await check(request, res);
  const problem = !result
    ? result === "" ? "an empty string" : String(result)
    : result instanceof Response ? "a Response"
    : result instanceof Error ? "an error"
    : undefined;
  if (problem) {
    throw new TypeError(
      `The guard returned ${problem}. Throw an error to reject the request, or return true if there is no user.`,
    );
  }
  return result;
}
