import type { OpMeta } from "../codegen/ir";
import type { Sent } from "./client";
import { BridgeError } from "./errors";
import { fail } from "./request";
import { invalidResponse, parseResponse, toError } from "./response";

/**
 * The result of `op.stream()`. `send` is called when the iteration starts, with a signal that belongs
 * to this stream only: aborting it closes the connection.
 */
export function createStream(
  op: OpMeta,
  callerSignal: AbortSignal | undefined,
  send: (signal: AbortSignal) => Promise<Sent>,
): AsyncIterable<unknown> {
  let used = false;
  return {
    [Symbol.asyncIterator]() {
      if (used) throw fail(op, "a stream can be iterated only once. Call stream() again");
      used = true;

      const connection = new AbortController();
      let left = false;
      const chunks = readChunks(op, callerSignal, connection, send, () => left);
      return {
        next: () => chunks.next(),
        // A generator runs return() only after a pending next(), which could wait for a chunk forever.
        return: () => {
          left = true;
          connection.abort();
          return chunks.return(undefined);
        },
      };
    },
  };
}

async function* readChunks(
  op: OpMeta,
  callerSignal: AbortSignal | undefined,
  connection: AbortController,
  send: (signal: AbortSignal) => Promise<Sent>,
  left: () => boolean,
): AsyncGenerator<unknown, undefined> {
  const { signal } = connection;
  // Not AbortSignal.any: Next supports browsers that do not have it, such as Safari 16.4.
  const onAbort = () => connection.abort(callerSignal?.reason);
  if (callerSignal?.aborted) onAbort();
  else callerSignal?.addEventListener("abort", onAbort);

  let complete = false;
  try {
    const { response, text, interrupted } = await send(signal);
    if (!response.ok || !isEventStream(response)) {
      const body = await text();
      if (!response.ok) parseResponse(op, response, body);
      throw invalidResponse(op, response, body, "a response that is not an event stream");
    }

    const reader = response.body?.getReader();
    const cancel = () => void reader?.cancel().catch(() => {});
    // Ends a pending read even if the abort does not reach the body, for example of a cloned response.
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel);

    const truncated = (options?: { cause: unknown }) =>
      new BridgeError("STREAM_TRUNCATED", `${op.id}: the stream ended before it was complete`, {
        status: response.status,
        data: undefined,
        operation: op.id,
        ...options,
      });
    const parser = new SseParser();
    while (true) {
      const result = await reader?.read().catch((cause: unknown) => {
        throw interrupted(cause, () => truncated({ cause }));
      });
      signal.throwIfAborted();
      if (!result || result.done) throw truncated();

      for (const event of parser.push(result.value)) {
        // The caller may have aborted while it handled the previous chunk.
        signal.throwIfAborted();
        if (event.name === "data") {
          yield parseData(op, response, event.data);
        } else if (event.name === "error") {
          throw toError(op, response, event.data, parseData(op, response, event.data));
        } else if (event.name === "done") {
          complete = true;
          // The server ends the response now. Reading that end lets the connection be used again.
          const close = () => connection.abort();
          reader?.read().then(close, close);
          return;
        }
      }
    }
  } catch (error) {
    if (!left()) throw error;
  } finally {
    callerSignal?.removeEventListener("abort", onAbort);
    if (!complete) connection.abort();
  }
}

function isEventStream(response: Response): boolean {
  const type = response.headers.get("content-type")?.split(";", 1)[0];
  return type?.trim().toLowerCase() === "text/event-stream";
}

function parseData(op: OpMeta, response: Response, data: string): unknown {
  try {
    return JSON.parse(data);
  } catch (cause) {
    throw invalidResponse(op, response, data, "an event that is not JSON", cause);
  }
}

/** `name` is "" if the event has none. */
export type SseEvent = { name: string; data: string };

/** Parses `text/event-stream`. The bytes may be split anywhere, also within a character. */
export class SseParser {
  #decoder = new TextDecoder();
  /** The current line so far. Only new text is searched for line endings, so long lines stay cheap. */
  #line = "";
  #afterCr = false;
  #name = "";
  #data: string[] = [];

  /** Returns the events that these bytes complete. */
  push(bytes: Uint8Array): SseEvent[] {
    let text = this.#decoder.decode(bytes, { stream: true });
    if (text === "") return [];
    // The "\r" already ended the line, so this is the second half of "\r\n".
    if (this.#afterCr && text.startsWith("\n")) text = text.slice(1);
    this.#afterCr = text.endsWith("\r");

    const lines = text.split(/\r\n|\r|\n/);
    lines[0] = this.#line + lines[0];
    this.#line = lines.pop() ?? "";

    const events: SseEvent[] = [];
    for (const line of lines) {
      if (line !== "") {
        this.#readField(line);
      } else if (this.#name || this.#data.length > 0) {
        events.push({ name: this.#name, data: this.#data.join("\n") });
        this.#name = "";
        this.#data = [];
      }
    }
    return events;
  }

  #readField(line: string): void {
    // A comment starts with ":", so its field name is empty.
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") this.#name = value;
    else if (field === "data") this.#data.push(value);
  }
}
