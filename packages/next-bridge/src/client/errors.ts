/** One failed rule. `path` looks like "body.items.0.name". */
export type ValidationIssue = { path: string; message: string };

/** Data of the error codes that every operation can produce, from the server SDKs or the client. */
export type BuiltInErrors = {
  VALIDATION_ERROR: { issues: ValidationIssue[] };
  CROSS_ORIGIN_REQUEST: undefined;
  PAYLOAD_TOO_LARGE: undefined;
  UNSUPPORTED_MEDIA_TYPE: undefined;
  INTERNAL_SERVER_ERROR: undefined;
  BAD_REQUEST: undefined;
  UNAUTHORIZED: undefined;
  FORBIDDEN: undefined;
  NOT_FOUND: undefined;
  CONFLICT: undefined;
  TOO_MANY_REQUESTS: undefined;
  /** The request got no complete response. See `cause`. */
  NETWORK_ERROR: undefined;
  /** The response did not come from a next-bridge handler. `body` is its beginning, for debugging. */
  INVALID_RESPONSE: { body: string };
  STREAM_TRUNCATED: undefined;
};

export class BridgeError<Code extends string = string, Data = unknown> extends Error {
  readonly code: Code;
  /** HTTP status, or `undefined` if there was no response. */
  readonly status: number | undefined;
  readonly data: Data;

  constructor(
    code: Code,
    message: string,
    options: { status: number | undefined; data: Data; cause?: unknown },
  ) {
    super(message, "cause" in options ? { cause: options.cause } : undefined);
    this.name = "BridgeError";
    this.code = code;
    this.status = options.status;
    this.data = options.data;
  }
}
