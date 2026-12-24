import type { OpMeta } from "../codegen/ir";
import { BridgeError } from "./errors";

/** Returns the data of a successful response, or throws a `BridgeError`. */
export function parseResponse(op: OpMeta, response: Response, text: string): unknown {
  if (response.status === 204) return undefined;
  if (text === "") throw invalidResponse(op, response, text, "an empty body");

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (cause) {
    throw invalidResponse(op, response, text, "a body that is not JSON", cause);
  }
  if (response.ok) return json;

  throw toError(op, response, text, json);
}

/** Turns the JSON of an error response, or of an `error` event, into a `BridgeError`. */
export function toError(op: OpMeta, response: Response, text: string, json: unknown): BridgeError {
  if (!isErrorBody(json)) return invalidResponse(op, response, text, "an unknown error format");
  return new BridgeError(json.code, json.message, { status: response.status, data: json.data, operation: op.id });
}

function isErrorBody(json: unknown): json is { code: string; message: string; data?: unknown } {
  if (typeof json !== "object" || json === null) return false;
  const { code, message, data } = json as Record<string, any>;
  if (typeof code !== "string" || typeof message !== "string") return false;
  // Callers rely on `issues`, so a proxy that uses the same code must not pass.
  return code !== "VALIDATION_ERROR" || Array.isArray(data?.issues);
}

export function invalidResponse(
  op: OpMeta,
  response: Response,
  text: string,
  got: string,
  cause?: unknown,
): BridgeError {
  return new BridgeError(
    "INVALID_RESPONSE",
    `${op.id}: expected a next-bridge response, got ${got} (status ${response.status})`,
    { status: response.status, data: { body: text.slice(0, 200) }, cause, operation: op.id },
  );
}
