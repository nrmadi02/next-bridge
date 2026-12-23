import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

// The client has no API for a body that is not valid, and does not show the status and headers of every
// response. Both transports get the same `Request` and return a `Response`, so this looks there: it
// changes the first `Request` that is made, and remembers the last `Response` whose headers were read.

export type Raw = { body: Uint8Array<ArrayBuffer> | null; contentType: string | undefined; chunked: boolean };
type Context = { raw: Raw | undefined; response: Response | undefined; onResponse: () => void };

const KEY = Symbol.for("demo.observe");
const global = globalThis as typeof globalThis & { [KEY]?: AsyncLocalStorage<Context> };

function install(): AsyncLocalStorage<Context> {
  const contexts = new AsyncLocalStorage<Context>();

  const Original = globalThis.Request;
  class PatchedRequest extends Original {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      const context = contexts.getStore();
      const raw = context?.raw;
      if (!context || !raw) {
        super(input, init);
        return;
      }
      context.raw = undefined; // The `NextRequest` of a direct call must get its body from the client.
      const headers = new Headers(init?.headers);
      headers.delete("content-type");
      if (raw.contentType !== undefined) headers.set("content-type", raw.contentType);
      // Bytes, because a string would add a content type.
      const body = raw.chunked && raw.body ? new Blob([raw.body]).stream() : raw.body;
      super(input, { ...init, headers, body, ...(raw.chunked && { duplex: "half" }) } as RequestInit);
    }
  }
  globalThis.Request = PatchedRequest;

  const headers = Object.getOwnPropertyDescriptor(Response.prototype, "headers")!;
  Object.defineProperty(Response.prototype, "headers", {
    ...headers,
    get(this: Response) {
      const context = contexts.getStore();
      if (context && !context.response) context.onResponse();
      if (context) context.response = this;
      return headers.get!.call(this);
    },
  });
  return contexts;
}

/** Runs one call of the client. With `raw`, that is the body, whatever the client wanted to send. */
export async function observe(
  raw: Raw | undefined,
  onResponse: () => void,
  call: () => Promise<void>,
): Promise<Response | undefined> {
  const context: Context = { raw, response: undefined, onResponse };
  await (global[KEY] ??= install()).run(context, call);
  if (context.raw) throw new Error("The client has not made a request");
  return context.response;
}
