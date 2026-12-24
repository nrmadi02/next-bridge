import type { NextRequest } from "next/server";
import { type ErrorDefinition, errorResponse } from "./errors";
import { inputReader } from "./handler";
import { createResponse, type ResponseState } from "./response";
import { clientLeft, isAbort } from "./stream";
import type { FileOptions, FileResult, HandlerChecks, HandlerInput, RouteHandler, Schema, TypesOfHandler } from "./types";

/**
 * Creates a Route Handler that sends a file.
 *
 * ```ts
 * export const GET = defineFile({
 *   params: z.object({ id: z.string() }),
 *   handler: async function download({ params }) {
 *     return { filename: "report.csv", contentType: "text/csv", body: await openReport(params.id) };
 *   },
 * });
 * ```
 *
 * It takes the same options as `defineHandler`. An error up to the first chunk of `body` is a normal
 * error response. A later one is logged and breaks the connection, so that the client does not take
 * the file for complete. When the client disconnects, `body` is cancelled.
 */
export function defineFile<
  P extends Schema | undefined = undefined,
  Q extends Schema | undefined = undefined,
  B extends Schema | undefined = undefined,
  F extends Schema | undefined = undefined,
  const A extends readonly string[] = [],
  const E extends readonly ErrorDefinition[] = [],
>(
  options: FileOptions<P, Q, B, F, A, E> & HandlerChecks<P, Q, B, F, A>,
): RouteHandler<TypesOfHandler<P, Q, B, F, E, Blob>> {
  const { handler, errors = [] } = options as FileOptions<P, Q, B, F, A, E>;
  const readInput = inputReader(options);

  return async (request: NextRequest, context: { params: Promise<any> }) => {
    try {
      const { res, toFileResponse } = createResponse();
      const input = await readInput(request, context, res);
      const result = await handler({ request, res, ...input } as unknown as HandlerInput<P, Q, B, F>);
      return await fileResponse(request, result, toFileResponse);
    } catch (error) {
      if (request.signal.aborted && isAbort(error, request.signal.reason)) return clientLeft();
      return errorResponse(error, errors);
    }
  };
}

async function fileResponse(
  request: NextRequest,
  result: FileResult,
  toFileResponse: ResponseState["toFileResponse"],
): Promise<Response> {
  assertFileResult(result);
  const { body } = result;
  // A Blob can fail while it is read, for example if it comes from `fs.openAsBlob`.
  const source = body instanceof Blob ? body.stream() : body;
  if (!(source instanceof ReadableStream)) return toFileResponse(source, result);

  const file = await openFile(source, request.signal);
  if (!file) return clientLeft();
  try {
    return toFileResponse(file, result);
  } catch (error) {
    void file.cancel(error);
    throw error;
  }
}

/** Waits for the first chunk of `source`. Returns `undefined` if the client leaves before that. */
async function openFile(
  source: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStream<Uint8Array> | undefined> {
  const reader = source.getReader();
  let sink: ReadableStreamDefaultController<Uint8Array> | undefined;
  let stopped = false;

  const stop = (reason: unknown) => {
    stopped = true;
    signal.removeEventListener("abort", onAbort);
    // Also ends a pending `read()`. Not awaited: the source may never settle it.
    reader.cancel(reason).catch(() => {});
  };
  const onAbort = () => {
    stop(signal.reason);
    sink?.error(signal.reason);
  };
  signal.addEventListener("abort", onAbort);
  if (signal.aborted) onAbort();

  /** The next chunk that is not empty, or `undefined` at the end. */
  const read = async (): Promise<Uint8Array | undefined> => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return undefined;
      if (!(value instanceof Uint8Array)) throw new TypeError(`The body sent a chunk of type ${typeof value}, not a Uint8Array.`);
      if (value.length > 0) return value;
    }
  };

  let first: Uint8Array | undefined;
  try {
    first = await read();
  } catch (error) {
    if (stopped) return undefined;
    stop(error);
    throw error;
  }
  if (stopped) return undefined;

  let next = async () => {
    next = read;
    return first;
  };
  return new ReadableStream<Uint8Array>(
    {
      start: (controller) => void (sink = controller),
      async pull(controller) {
        try {
          const chunk = await next();
          if (stopped) return;
          if (chunk) return controller.enqueue(chunk);
          signal.removeEventListener("abort", onAbort);
          controller.close();
        } catch (error) {
          if (stopped) return;
          console.error("[next-bridge] The connection was closed, because the file could not be sent completely", error);
          stop(error);
          controller.error(error);
        }
      },
      cancel: stop,
    },
    // No buffer: `pull` is only called when the client waits for data.
    { highWaterMark: 0 },
  );
}

function assertFileResult(result: unknown): asserts result is FileResult {
  if (result instanceof Response) {
    throw new TypeError("The handler returned a Response. Return { body } and use `res` for status and headers.");
  }
  const body = (result as Partial<FileResult> | null | undefined)?.body as unknown;
  if (
    typeof body !== "string" &&
    !(body instanceof ReadableStream || body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body))
  ) {
    throw new TypeError(
      "The handler of defineFile must return { body }, where body is a ReadableStream, Blob, ArrayBuffer, typed array, " +
        "or string. Convert a Node.js stream with Readable.toWeb().",
    );
  }
}
