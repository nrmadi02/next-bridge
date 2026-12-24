import type { NextRequest } from "next/server";
import { reportInternalError } from "./on-internal-error";

/** JSON body of every error response. `data` is absent if the error carries no data. */
export type ErrorBody = { code: string; message: string; data?: unknown };

/** Thrown by a handler to send a domain error. Created with `definition.new(...)`. */
export class DomainError<Code extends string = string, Data = unknown> extends Error {
  override readonly name = "DomainError";
  readonly definition: ErrorDefinition<Code, Data>;
  readonly data: Data;

  constructor(definition: ErrorDefinition<Code, Data>, data: Data, message: string) {
    super(message);
    this.definition = definition;
    this.data = data;
  }

  get code(): Code {
    return this.definition.code;
  }

  get status(): number {
    return this.definition.status;
  }
}

/** Result of `defineError`. `Data` is `undefined` for an error without data. */
export interface ErrorDefinition<Code extends string = string, Data = unknown> {
  readonly code: Code;
  readonly status: number;
  /** Never exists at runtime. */
  readonly __data?: Data;
}

export interface ErrorWithData<Code extends string, Data> extends ErrorDefinition<Code, Data> {
  // A property, because `new(...)` in an interface declares a constructor.
  readonly new: (data: Data, message: string) => DomainError<Code, Data>;
}

export interface ErrorWithoutData<Code extends string> extends ErrorDefinition<Code, undefined> {
  readonly new: (message: string) => DomainError<Code, undefined>;
}

/**
 * Defines a domain error. Register it in the `errors` option of every handler that throws it.
 *
 * ```ts
 * const ErrLocked = defineError("LOCKED", 423);
 * const ErrOutOfStock = defineError<{ available: number }>()("OUT_OF_STOCK", 409);
 *
 * throw ErrLocked.new("Locked by another user");
 * throw ErrOutOfStock.new({ available: 2 }, "Not enough stock");
 * ```
 *
 * The extra `()` is needed because TypeScript cannot take `Data` explicitly and infer the literal
 * type of the code in the same call.
 */
export function defineError<Code extends string>(code: Code, status: number): ErrorWithoutData<Code>;
export function defineError<Data>(): <Code extends string>(code: Code, status: number) => ErrorWithData<Code, Data>;
export function defineError(code?: string, status?: number): unknown {
  if (code !== undefined) return withoutData(code, status as number);
  return (code: string, status: number): ErrorWithData<string, unknown> => {
    assertErrorStatus(code, status);
    return {
      code,
      status,
      new(data, message) {
        return new DomainError(this, data, message);
      },
    };
  };
}

/** With any other status, the caller would take the error for a result. */
function assertErrorStatus(code: string, status: number): void {
  if (!Number.isInteger(status) || status < 400 || status > 599) {
    throw new RangeError(`The error "${code}" needs a status between 400 and 599, not ${status}`);
  }
}

function withoutData<Code extends string>(code: Code, status: number): ErrorWithoutData<Code> {
  assertErrorStatus(code, status);
  return {
    code,
    status,
    new(message) {
      return new DomainError<Code, undefined>(this, undefined, message);
    },
  };
}

// Can be thrown from any handler without being registered.
export const ErrBadRequest: ErrorWithoutData<"BAD_REQUEST"> = defineError("BAD_REQUEST", 400);
export const ErrUnauthorized: ErrorWithoutData<"UNAUTHORIZED"> = defineError("UNAUTHORIZED", 401);
export const ErrForbidden: ErrorWithoutData<"FORBIDDEN"> = defineError("FORBIDDEN", 403);
export const ErrNotFound: ErrorWithoutData<"NOT_FOUND"> = defineError("NOT_FOUND", 404);
export const ErrConflict: ErrorWithoutData<"CONFLICT"> = defineError("CONFLICT", 409);
export const ErrTooManyRequests: ErrorWithoutData<"TOO_MANY_REQUESTS"> = defineError("TOO_MANY_REQUESTS", 429);

// Sent by the SDK itself.
export type Issue = { path: string; message: string };
export const ErrValidation: ErrorWithData<"VALIDATION_ERROR", { issues: Issue[] }> =
  defineError<{ issues: Issue[] }>()("VALIDATION_ERROR", 400);
export const ErrCrossOrigin: ErrorWithoutData<"CROSS_ORIGIN_REQUEST"> = defineError("CROSS_ORIGIN_REQUEST", 403);
export const ErrPayloadTooLarge: ErrorWithoutData<"PAYLOAD_TOO_LARGE"> = defineError("PAYLOAD_TOO_LARGE", 413);
export const ErrUnsupportedMediaType: ErrorWithoutData<"UNSUPPORTED_MEDIA_TYPE"> =
  defineError("UNSUPPORTED_MEDIA_TYPE", 415);

const builtIn: readonly ErrorDefinition[] = [
  ErrBadRequest,
  ErrUnauthorized,
  ErrForbidden,
  ErrNotFound,
  ErrConflict,
  ErrTooManyRequests,
  ErrValidation,
  ErrCrossOrigin,
  ErrPayloadTooLarge,
  ErrUnsupportedMediaType,
];

/**
 * Turns anything a handler throws into a response. Errors that are neither built in nor registered
 * are logged and become `INTERNAL_SERVER_ERROR`. Its message has details only if NODE_ENV is "development".
 *
 * Rethrows the errors that Next.js uses for control flow, see `isNextControlFlow`.
 */
export function errorResponse(thrown: unknown, registered: readonly ErrorDefinition[], request: NextRequest): Response {
  if (!(thrown instanceof DomainError) && !fromNextAccessError(thrown) && isNextControlFlow(thrown)) throw thrown;
  if (request.signal.aborted && isAbort(thrown, request.signal.reason)) return clientLeft();

  const { status, json } = serializeError(thrown, registered, request);
  const headers = new Headers({ "content-type": "application/json" });
  // The rest of the body was not read, so the connection ends here. Without this header, the client
  // sends its next request on it, and that one fails. Go's http.MaxBytesReader does the same.
  if (status === ErrPayloadTooLarge.status) headers.set("connection", "close");
  return new Response(json, { status, headers });
}

/** Nobody receives it, but Next.js needs a response. 499 is what proxies log for a closed connection. */
export function clientLeft(): Response {
  return new Response(null, { status: 499 });
}

export function isAbort(error: unknown, reason: unknown): boolean {
  return error === reason || (error instanceof Error && (error.name === "AbortError" || error.cause === reason));
}

type SerializedError = { status: number; json: string };

/** The status and body of `errorResponse`, also for the control flow errors of Next.js. */
export function serializeError(
  thrown: unknown,
  registered: readonly ErrorDefinition[],
  request: NextRequest,
): SerializedError {
  const error = fromNextAccessError(thrown) ?? thrown;
  let detail: string;
  if (error instanceof DomainError) {
    // Built-in errors are compared by identity. An unregistered error may have the same code, but other data.
    if (
      builtIn.includes(error.definition) ||
      registered.some(({ code, status }) => code === error.code && status === error.status)
    ) {
      try {
        // JSON.stringify leaves out `data` if it is undefined.
        return serialize(error.status, { code: error.code, message: error.message, data: error.data });
      } catch (cause) {
        // The data cannot be represented in JSON, e.g. it contains a bigint.
        return internalError(cause, `The data of error "${error.code}" could not be sent: ${messageOf(cause)}`, request);
      }
    }
    detail = `Error "${error.code}" is not listed in the "errors" option of this handler: ${error.message}`;
  } else {
    detail = messageOf(error);
  }
  return internalError(error, detail, request);
}

function internalError(error: unknown, detail: string, request: NextRequest): SerializedError {
  reportInternalError(detail, error, request);
  const message = process.env.NODE_ENV === "development" ? detail : "Internal server error";
  return serialize(500, { code: "INTERNAL_SERVER_ERROR", message });
}

function serialize(status: number, body: ErrorBody): SerializedError {
  return { status, json: JSON.stringify(body) };
}

function messageOf(error: unknown): string {
  try {
    return error instanceof Error ? error.message : String(error);
  } catch {
    return "The handler threw a value that cannot be converted to text"; // e.g. Object.create(null)
  }
}

function digestOf(error: unknown): string {
  const digest = typeof error === "object" && error !== null && "digest" in error ? error.digest : undefined;
  return typeof digest === "string" ? digest : "";
}

/**
 * `notFound()`, `forbidden()`, and `unauthorized()` from next/navigation. Next.js would answer with
 * the right status but an empty body, which a typed caller cannot read.
 */
function fromNextAccessError(error: unknown): DomainError | undefined {
  switch (digestOf(error)) {
    case "NEXT_HTTP_ERROR_FALLBACK;401":
      return ErrUnauthorized.new("Unauthorized");
    case "NEXT_HTTP_ERROR_FALLBACK;403":
      return ErrForbidden.new("Forbidden");
    case "NEXT_HTTP_ERROR_FALLBACK;404":
      return ErrNotFound.new("Not found");
  }
  return undefined;
}

/**
 * `redirect()`, and the errors that stop a prerender when a handler reads request data. Catching the
 * latter would store an error response as the prerendered result. Matches what `unstable_rethrow`
 * checks; importing it would make this module fail outside a bundler.
 */
function isNextControlFlow(error: unknown): boolean {
  const digest = digestOf(error);
  return (
    digest.startsWith("NEXT_REDIRECT;") ||
    digest === "DYNAMIC_SERVER_USAGE" ||
    digest === "HANGING_PROMISE_REJECTION" ||
    digest === "NEXT_PRERENDER_INTERRUPTED" ||
    digest === "BAILOUT_TO_CLIENT_SIDE_RENDERING" ||
    (error instanceof Error && error.cause !== undefined && isNextControlFlow(error.cause))
  );
}
