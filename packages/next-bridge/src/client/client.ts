import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { Manifest, OpMeta, Transport, Validators } from "../codegen/ir";
import { buildAdapters } from "./adapters";
import { buildSchema, type Check, createCheck, type InputError } from "./check";
import { BridgeError } from "./errors";
import { readFile } from "./file";
import { type BridgeRequest, buildRequest, fail } from "./request";
import { invalidResponse, parseResponse } from "./response";
import { createStream } from "./stream";
import type { CallOptions, Client, Result, SchemaOptions, WithMeta } from "./types";

export type ClientOptions = {
  /**
   * From the generated file manifest.validators.ts. Every call then checks its input first, and fails
   * with a `VALIDATION_ERROR` instead of sending a request that the server would reject.
   */
  validators?: Validators | undefined;
  /**
   * Sends the requests instead of the global `fetch`, for example to add a header or to handle a 401 in one
   * place. The request is complete, and its headers can still be changed. An error that it throws becomes a
   * `NETWORK_ERROR`.
   */
  fetch?: ((request: Request) => Promise<Response>) | undefined;
};

/** Client for the browser. For Server Components and Server Actions, use `createServerClient`. */
export function createClient<Api>(
  manifest: Manifest<Api>,
  options: ClientOptions & { validators: Validators },
): Client<Api, CallOptions, true>;
export function createClient<Api>(manifest: Manifest<Api>, options?: ClientOptions): Client<Api, CallOptions>;
export function createClient<Api>(
  manifest: Manifest<Api>,
  { validators, fetch: customFetch }: ClientOptions = {},
): Client<Api, CallOptions> {
  const prepare: Prepare<CallOptions> = (_op, options) => {
    if (typeof location === "undefined") {
      throw new Error(
        "next-bridge: a client made with createClient was called outside a browser. " +
          'Use createServerClient from "next-go-bridge/client/server" on the server.',
      );
    }
    return {
      resolve: (path) => new URL(path, location.href).href,
      headers: options?.headers,
      transport: (_op, request) => {
        if (!customFetch) return fetch(request);
        const signal = options?.signal ?? null;
        // The function may ignore the signal, or wait for something else first.
        return orAborted(signal, async () => {
          const response = await customFetch(request);
          if (signal?.aborted) response.body?.cancel().catch(() => {});
          return response;
        });
      },
    };
  };
  return buildClient(manifest, prepare, validators && createCheck(validators));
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

/** A response that is not a redirect. Its body has not been read yet. */
export type Sent = {
  response: Response;
  /** Reads the whole body. */
  text: () => Promise<string>;
  /** Reads the whole body. An incomplete one is an error. */
  blob: () => Promise<Blob>;
  /**
   * What to throw when reading the body fails: `toBridgeError()`, unless the call was aborted or the
   * error belongs to the framework.
   */
  interrupted: (cause: unknown, toBridgeError: () => BridgeError) => unknown;
};

export type Prepare<Options> = (op: OpMeta, options: Options | undefined, request: BridgeRequest) => Call | Promise<Call>;

export function buildClient<Api, Options extends CallOptions>(
  manifest: Manifest<Api>,
  prepare: Prepare<Options>,
  check?: Check,
): Client<Api, Options> {
  // Plain objects without a prototype: an unknown name is `undefined`, including "then".
  const root: Record<string, any> = Object.create(null);
  for (const [id, operation] of Object.entries(manifest.operations)) {
    const names = id.split(".");
    const name = names.pop() as string;
    let namespace = root;
    for (const part of names) namespace = namespace[part] ??= Object.create(null);
    namespace[name] = buildOperation(manifest, { ...operation, id }, prepare, check);
  }
  return root as Client<Api, Options>;
}

function buildOperation<Options extends CallOptions>(
  manifest: Manifest,
  op: OpMeta,
  prepare: Prepare<Options>,
  check: Check | undefined,
) {
  /** Sends the request. Everything that all kinds of operations have in common happens here. */
  const send = async (input: unknown, options: Options | undefined): Promise<Sent> => {
    const built = buildRequest(manifest, op, input);
    const { path, body } = built;
    const call = await prepare(op, options, built);
    const signal = options?.signal ?? null;
    if (check) {
      const error = await orAborted(signal, async () => check(op, built));
      if (error) throw error;
    }
    const headers = new Headers(call.headers);
    // Only the runtime knows the boundary of a form.
    if (body instanceof FormData) headers.delete("content-type");
    else if (body !== undefined && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    const request = new Request(call.resolve(path), {
      ...call.init,
      method: op.method,
      headers,
      signal,
      body: body ?? null,
    });

    const interrupted: Sent["interrupted"] = (cause, toBridgeError) => {
      if (signal?.aborted) return signal.reason;
      call.rethrow?.(cause);
      if (cause instanceof Error && cause.name === "AbortError") return cause;
      return toBridgeError();
    };
    const networkError = (cause: unknown, status?: number): unknown =>
      interrupted(cause, () => {
        const hint = call.networkHint ? `. ${call.networkHint}` : "";
        return new BridgeError("NETWORK_ERROR", `${op.id}: the request failed${hint}`, {
          status,
          data: undefined,
          cause,
          operation: op.id,
        });
      });

    let response: Response;
    try {
      response = await call.transport(op, request);
    } catch (error) {
      throw networkError(error);
    }

    // Browsers hide the status of a redirect that is not followed.
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      response.body?.cancel().catch(() => {});
      throw invalidResponse(op, response, "", "a redirect");
    }

    await call.onResponse?.(response);

    const bodyFailed = (cause: unknown) => {
      throw networkError(cause, response.status);
    };
    return {
      response,
      // The signal does not reach the body if the option `fetch` ignores it.
      text: () => orAborted(signal, () => response.text()).catch(bodyFailed),
      blob: () => orAborted(signal, () => response.blob()).catch(bodyFailed),
      interrupted,
    };
  };

  // A code that is given, but `undefined`, matches nothing. Otherwise the type of the error could be wrong.
  const isError = (error: unknown, ...codes: [code?: string]): boolean =>
    error instanceof BridgeError && (codes.length ? error.code === codes[0] : error.operation === op.id);

  const hasInput = op.input !== "none" || op.body || op.segments.some((segment) => typeof segment !== "string");
  const validate = async (input?: unknown): Promise<Result<undefined, InputError>> => {
    const error = await check!(op, buildRequest(manifest, op, input));
    return error ? { ok: false, error } : { ok: true, data: undefined };
  };
  const schema = (options?: SchemaOptions): StandardSchemaV1 => buildSchema(manifest, op, check!, options);
  const validateMembers = check && hasInput ? { validate, schema } : undefined;

  if (op.kind === "stream") {
    const stream = (input?: unknown, options?: Options): AsyncIterable<unknown> =>
      createStream(op, options?.signal, (signal) => send(input, { ...options, signal } as Options));
    return { stream, isError, ...validateMembers };
  }

  const withMeta = async (input?: unknown, options?: Options): Promise<WithMeta<unknown>> => {
    const { response, text } = await send(input, options);
    const data = parseResponse(op, response, await text());
    return { data, status: response.status, headers: response.headers };
  };

  const isFile = op.kind === "file";
  const run = async (input?: unknown, options?: Options): Promise<unknown> =>
    isFile ? readFile(op, await send(input, options)) : (await withMeta(input, options)).data;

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

  const url = (input?: unknown): string => {
    if (op.method !== "GET") throw fail(op, `url() needs a GET operation, not ${op.method}`);
    return buildRequest(manifest, op, input).path;
  };

  return Object.assign(run, { safe, isError, url }, isFile ? undefined : { withMeta, ...buildAdapters(op, run) }, validateMembers);
}

/** Rejects as soon as the signal is aborted, although `run` may never end. */
export function orAborted<T>(signal: AbortSignal | null, run: () => Promise<T>): Promise<T> {
  if (!signal) return run();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    run().then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
