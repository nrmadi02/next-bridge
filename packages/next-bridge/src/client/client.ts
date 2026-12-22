import type { Manifest, OpMeta, Transport } from "../codegen/ir";
import { BridgeError } from "./errors";
import { buildRequest, fail } from "./request";
import type { CallOptions, Client, Result, WithMeta } from "./types";

/** Client for the browser. For Server Components and Server Actions, use `createServerClient`. */
export function createClient<Api>(manifest: Manifest<Api>): Client<Api, CallOptions> {
  return buildClient(manifest, (_op, options: CallOptions | undefined) => {
    if (typeof location === "undefined") {
      throw new Error(
        "next-bridge: a client made with createClient was called outside a browser. " +
          'Use createServerClient from "next-bridge/client/server" on the server.',
      );
    }
    return {
      resolve: (path) => new URL(path, location.href).href,
      headers: options?.headers,
      transport: (_op, request) => fetch(request),
    };
  });
}

/** What the browser client and the server client do differently, decided for each call. */
export type Call = {
  /** Turns "/api/post" into an absolute URL. */
  resolve: (path: string) => string;
  headers: HeadersInit | undefined;
  init?: RequestInit;
  transport: Transport;
  /** Runs before the response is parsed, also for error responses. */
  onResponse?: (response: Response) => Promise<void>;
  /** Throws errors that belong to the framework, so they are not reported as `NETWORK_ERROR`. */
  rethrow?: (error: unknown) => void;
  /** Added to the message of a `NETWORK_ERROR`. */
  networkHint?: string | undefined;
};

export type Prepare<Options> = (op: OpMeta, options: Options | undefined) => Call | Promise<Call>;

export function buildClient<Api, Options extends CallOptions>(
  manifest: Manifest<Api>,
  prepare: Prepare<Options>,
): Client<Api, Options> {
  // Plain objects without a prototype: an unknown name is `undefined`, including "then".
  const root: Record<string, any> = Object.create(null);
  for (const [id, operation] of Object.entries(manifest.operations)) {
    const names = id.split(".");
    const name = names.pop() as string;
    let namespace = root;
    for (const part of names) namespace = namespace[part] ??= Object.create(null);
    namespace[name] = buildOperation(manifest, { ...operation, id }, prepare);
  }
  return root as Client<Api, Options>;
}

function buildOperation<Options extends CallOptions>(
  manifest: Manifest,
  op: OpMeta,
  prepare: Prepare<Options>,
) {
  const withMeta = async (input?: unknown, options?: Options): Promise<WithMeta<unknown>> => {
    const { path, body } = buildRequest(manifest, op, input);
    const call = await prepare(op, options);
    const headers = new Headers(call.headers);
    if (body !== undefined && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    const signal = options?.signal ?? null;
    const request = new Request(call.resolve(path), {
      ...call.init,
      method: op.method,
      headers,
      signal,
      body: body ?? null,
    });

    const interrupted = (cause: unknown, status?: number): unknown => {
      if (signal?.aborted) return signal.reason;
      call.rethrow?.(cause);
      if (cause instanceof Error && cause.name === "AbortError") return cause;
      const hint = call.networkHint ? `. ${call.networkHint}` : "";
      return new BridgeError("NETWORK_ERROR", `${op.id}: the request failed${hint}`, {
        status,
        data: undefined,
        cause,
      });
    };

    let response: Response;
    try {
      response = await call.transport(op, request);
    } catch (error) {
      throw interrupted(error);
    }

    // Browsers hide the status of a redirect that is not followed.
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      response.body?.cancel().catch(() => {});
      throw invalidResponse(op, response, "", "a redirect");
    }

    await call.onResponse?.(response);

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw interrupted(error, response.status);
    }
    const data = parseResponse(op, response, text);
    return { data, status: response.status, headers: response.headers };
  };

  const run = async (input?: unknown, options?: Options): Promise<unknown> =>
    (await withMeta(input, options)).data;

  const safe = async (
    input?: unknown,
    options?: Options,
  ): Promise<Result<unknown, BridgeError>> => {
    try {
      return { ok: true, data: await run(input, options) };
    } catch (error) {
      if (error instanceof BridgeError) return { ok: false, error };
      throw error;
    }
  };

  const isError = (error: unknown, code: string): boolean =>
    error instanceof BridgeError && error.code === code;

  const url = (input?: unknown): string => {
    if (op.method !== "GET") throw fail(op, `url() needs a GET operation, not ${op.method}`);
    return buildRequest(manifest, op, input).path;
  };

  return Object.assign(run, { safe, withMeta, isError, url });
}

/** Returns the data of a successful response, or throws a `BridgeError`. */
function parseResponse(op: OpMeta, response: Response, text: string): unknown {
  if (response.status === 204) return undefined;
  if (text === "") throw invalidResponse(op, response, text, "an empty body");

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (cause) {
    throw invalidResponse(op, response, text, "a body that is not JSON", cause);
  }
  if (response.ok) return json;

  if (!isErrorBody(json)) throw invalidResponse(op, response, text, "an unknown error format");
  throw new BridgeError(json.code, json.message, { status: response.status, data: json.data });
}

function isErrorBody(json: unknown): json is { code: string; message: string; data?: unknown } {
  if (typeof json !== "object" || json === null) return false;
  const { code, message, data } = json as Record<string, any>;
  if (typeof code !== "string" || typeof message !== "string") return false;
  // Callers rely on `issues`, so a proxy that uses the same code must not pass.
  return code !== "VALIDATION_ERROR" || Array.isArray(data?.issues);
}

function invalidResponse(
  op: OpMeta,
  response: Response,
  text: string,
  got: string,
  cause?: unknown,
): BridgeError {
  return new BridgeError(
    "INVALID_RESPONSE",
    `${op.id}: expected a next-bridge response, got ${got} (status ${response.status})`,
    { status: response.status, data: { body: text.slice(0, 200) }, cause },
  );
}
