import type { NextRequest } from "next/server";
import { type ErrorDefinition, errorResponse, serializeError } from "./errors";
import { inputReader } from "./handler";
import { createResponse, type ResponseState } from "./response";
import type {
  ChunkCheck,
  HandlerChecks,
  Jsonify,
  RouteHandler,
  Schema,
  StreamInput,
  StreamOptions,
  TypesOfHandler,
} from "./types";

const HEARTBEAT_INTERVAL = 15_000;

const encoder = new TextEncoder();
const PING = encoder.encode(": ping\n\n");

/** `last` marks the event that ends the stream. */
type StreamEvent = { bytes: Uint8Array; last: boolean };
const DONE: StreamEvent = { bytes: encode("done", "{}"), last: true };

function encode(event: "data" | "error" | "done", json: string): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${json}\n\n`);
}

/**
 * Creates a Route Handler that streams the chunks of a named async generator as server-sent events.
 *
 * ```ts
 * export const POST = defineStream({
 *   body: z.object({ prompt: z.string() }),
 *   handler: async function* chat({ body, signal }) {
 *     for await (const text of generate(body.prompt, { signal })) yield { text };
 *   },
 * });
 * ```
 *
 * It takes the same options as `defineHandler`. An error before the first chunk is a normal error
 * response. A later one ends the stream with an `error` event that has the same content.
 *
 * When the client disconnects, `signal` fires and the generator is stopped, so its `finally` blocks run.
 * JavaScript cannot interrupt an `await`: they run once the promise that the generator waits for settles.
 */
export function defineStream<
  P extends Schema | undefined = undefined,
  Q extends Schema | undefined = undefined,
  B extends Schema | undefined = undefined,
  F extends Schema | undefined = undefined,
  const A extends readonly string[] = [],
  const E extends readonly ErrorDefinition[] = [],
  C = unknown,
>(
  options: StreamOptions<P, Q, B, F, A, E, C> & HandlerChecks<P, Q, B, F, A> & ChunkCheck<C>,
): RouteHandler<TypesOfHandler<P, Q, B, F, E, Jsonify<Awaited<C>>>> {
  const { handler, errors = [] } = options as StreamOptions<P, Q, B, F, A, E, C>;
  const readInput = inputReader(options);

  return async (request: NextRequest, context: { params: Promise<any> }) => {
    // Next.js would store the events of a GET stream at build time if it read no request data. This
    // stops the prerender. Outside of `try`, because what it throws is only for Next.js.
    void request.headers;

    try {
      const response = createResponse();
      const input = await readInput(request, context, response.res);
      return await streamResponse(
        request,
        response,
        (extra) => handler({ request, ...input, ...extra } as unknown as StreamInput<P, Q, B, F>),
        errors,
      );
    } catch (error) {
      return errorResponse(error, errors);
    }
  };
}

/** Waits for the first event, so everything thrown here can still become an error response. */
async function streamResponse(
  request: NextRequest,
  { res, toStreamResponse }: ResponseState,
  start: (extra: Pick<StreamInput<undefined, undefined, undefined>, "res" | "signal">) => AsyncGenerator<unknown>,
  errors: readonly ErrorDefinition[],
): Promise<Response> {
  if (request.signal.aborted) return clientLeft();

  const disconnect = new AbortController();
  const { signal } = disconnect;
  const chunks = start({ res, signal });
  assertAsyncGenerator(chunks);

  let sink: ReadableStreamDefaultController<Uint8Array> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  const onRequestAbort = () => disconnect.abort(request.signal.reason);
  request.signal.addEventListener("abort", onRequestAbort);

  /** Runs after the last event, and after a disconnect. */
  const release = async () => {
    clearInterval(heartbeat);
    request.signal.removeEventListener("abort", onRequestAbort);
    try {
      // Runs `finally` blocks. Waits for a pending `next()`, and does nothing if the generator has ended.
      await chunks.return(undefined);
    } catch (error) {
      logUnsent(error);
    }
  };

  /** For an error that can no longer be sent. A generator that was stopped by `signal` did nothing wrong. */
  const logUnsent = (error: unknown) => {
    if (!(signal.aborted && isAbort(error, signal.reason))) serializeError(error, errors);
  };

  const left = new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => {
      sink?.error(signal.reason);
      resolve();
    });
  });
  // The generator is only used in continuations of this function, never directly in a callback of the
  // stream or the signal. Those run outside the request's async context, where `cookies()` fails.
  void left.then(release);

  const nextEvent = async (): Promise<StreamEvent> => {
    try {
      const { done, value } = await chunks.next();
      return done ? DONE : { bytes: encode("data", chunkToJson(value)), last: false };
    } catch (error) {
      if (!signal.aborted) throw error;
      logUnsent(error);
      return DONE; // Never sent.
    }
  };

  let resolveDemand = () => {};
  const nextDemand = () => new Promise<void>((resolve) => (resolveDemand = resolve));
  let demand = nextDemand();

  const send = async (event: StreamEvent, sink: ReadableStreamDefaultController<Uint8Array>) => {
    await demand;
    while (!signal.aborted) {
      // Before `enqueue`, which may ask for the next event. A ping can answer a read while the generator
      // works, and the read after it belongs to this event, so it must not count as demand for the next.
      demand = nextDemand();
      sink.enqueue(event.bytes);
      if (event.last) {
        sink.close();
        await release();
        return;
      }
      heartbeat ??= startHeartbeat(sink);

      await demand;
      if (signal.aborted) return;
      try {
        event = await nextEvent();
      } catch (error) {
        event = { bytes: encode("error", serializeError(error, errors).json), last: true };
      }
    }
  };

  try {
    const first = await Promise.race([nextEvent(), left]);
    if (!first || signal.aborted) return clientLeft();

    const events = new ReadableStream<Uint8Array>(
      {
        start: (controller) => void (sink = controller),
        pull: () => resolveDemand(),
        // Not awaited: the generator may wait for a promise that ignores the signal.
        cancel: (reason) => disconnect.abort(reason),
      },
      // No buffer: `pull` is only called when the client waits for data.
      { highWaterMark: 0 },
    );
    const response = toStreamResponse(events);
    // Without a last event, the client would wait forever. Aborting closes the connection.
    send(first, sink!).catch((error: unknown) => disconnect.abort(error));
    return response;
  } catch (error) {
    void release();
    throw error;
  }
}

function startHeartbeat(sink: ReadableStreamDefaultController<Uint8Array>): ReturnType<typeof setInterval> {
  const timer = setInterval(() => {
    // Not if the client has yet to read something, or pings would pile up.
    if (sink.desiredSize === 0) sink.enqueue(PING);
  }, HEARTBEAT_INTERVAL);
  // Only a number in the Edge runtime.
  if (typeof timer === "object") timer.unref();
  return timer;
}

/** Nobody receives it, but Next.js needs a response. 499 is what proxies log for a closed connection. */
export function clientLeft(): Response {
  return new Response(null, { status: 499 });
}

function chunkToJson(chunk: unknown): string {
  if (chunk instanceof Response) throw new TypeError("The handler yielded a Response. Yield the data itself.");
  const json: string | undefined = JSON.stringify(chunk);
  if (json === undefined) throw new TypeError(`The handler yielded a ${typeof chunk}, which JSON cannot represent.`);
  return json;
}

function assertAsyncGenerator(value: unknown): asserts value is AsyncGenerator<unknown> {
  const generator = value as Partial<AsyncGenerator<unknown>> | null | undefined;
  if (typeof generator?.next !== "function" || typeof generator.return !== "function" || !(Symbol.asyncIterator in generator)) {
    throw new TypeError("The handler of defineStream must be an async generator: async function* name() { ... }");
  }
}

export function isAbort(error: unknown, reason: unknown): boolean {
  return error === reason || (error instanceof Error && (error.name === "AbortError" || error.cause === reason));
}
