import { createHash } from "node:crypto";
import { Agent, type IncomingMessage, request as httpRequest } from "node:http";

export type Request = {
  method?: string;
  /** Sent as it is, without the normalization of `fetch`. */
  path: string;
  /** Any header, also those that `fetch` does not allow, such as Host. */
  headers?: Record<string, string>;
  body?: string | Buffer;
  /** Sends the body without a Content-Length. */
  chunked?: boolean;
  /** In milliseconds. */
  timeout?: number;
};

export type Response = {
  status: number;
  headers: Record<string, string | undefined>;
  cookies: Cookie[];
  text: string;
  bytes: Buffer;
};

/** Attribute names are lowercase, and so is the value of SameSite. */
export type Cookie = { name: string; value: string } & Record<string, string | true>;

/** Without an agent, every request has its own connection, so no case can affect another one. */
export function send(base: string, request: Request, agent: Agent | false = false): Promise<Response> {
  const { hostname, port } = new URL(base);
  const { method = "GET", path, body, chunked, timeout = 30_000 } = request;
  const headers: Record<string, string | number> = { ...request.headers };
  if (body !== undefined && !chunked) headers["content-length"] = Buffer.byteLength(body);

  return new Promise((resolve, reject) => {
    const outgoing = httpRequest({ hostname, port, method, path, headers, agent }, (incoming) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk) => chunks.push(chunk));
      incoming.on("error", reject);
      incoming.on("end", () => {
        const bytes = Buffer.concat(chunks);
        const { "set-cookie": cookies = [], ...rest } = incoming.headers;
        resolve({
          status: incoming.statusCode as number,
          headers: rest as Record<string, string | undefined>,
          cookies: cookies.map(parseCookie),
          text: bytes.toString(),
          bytes,
        });
      });
    });
    outgoing.on("error", reject);
    // The socket can still fail after the response, when it no longer belongs to the request.
    outgoing.on("socket", (socket) => socket.on("error", () => {}));
    outgoing.setTimeout(timeout, () => outgoing.destroy(new Error(`No response within ${timeout} ms`)));
    if (chunked && body !== undefined) outgoing.write(body);
    outgoing.end(chunked ? undefined : body);
  });
}

/** A part of a form. `name` and `filename` are written as they are, so a test can do what no browser does. */
export type Part = { name: string; value: string | Buffer; filename?: string; type?: string };

const BOUNDARY = "----demo-boundary";

/** A request with a form. `FormData` could not send broken ones. */
export function form(path: string, parts: Part[], change = (body: Buffer) => body, method = "POST"): Request {
  const encoded = parts.flatMap(({ name, value, filename, type }) => [
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"${filename === undefined ? "" : `; filename="${filename}"`}\r\n`,
    `${type === undefined ? "" : `Content-Type: ${type}\r\n`}\r\n`,
    value,
    "\r\n",
  ]);
  const body = Buffer.concat([...encoded, `--${BOUNDARY}--\r\n`].map((part) => (typeof part === "string" ? Buffer.from(part) : part)));
  return { method, path, headers: { "content-type": `multipart/form-data; boundary=${BOUNDARY}` }, body: change(body) };
}

/** A form with one file, `size` bytes in total. */
export function formOfSize(path: string, size: number, chunked = false): Request {
  const fields = [{ name: "title", value: "big" }];
  const file = (length: number) => ({ name: "file", filename: "big.bin", type: "application/octet-stream", value: Buffer.alloc(length, 7) });
  const overhead = (form(path, [...fields, file(0)]).body as Buffer).length;
  return { ...form(path, [...fields, file(size - overhead)]), chunked };
}

/** What the server says about a file, or what a download consists of. */
export function checksum(bytes: Uint8Array): { size: number; sha256: string } {
  return { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** One event as `[name, data]`, or a comment as `[":", text]`. */
export type StreamEvent = [name: string, data: unknown];

/** Stricter than the client: Go and TypeScript send exactly this format. */
export function parseEvents(text: string): StreamEvent[] {
  if (!text.endsWith("\n\n")) throw new Error(`Not a whole event at the end: ${JSON.stringify(text)}`);
  return text.slice(0, -2).split("\n\n").map((block) => {
    if (block === ": ping") return [":", "ping"];
    const match = /^event: (\w+)\ndata: ([^\n]*)$/.exec(block);
    if (!match) throw new Error(`Not an event: ${JSON.stringify(block)}`);
    return [match[1]!, JSON.parse(match[2]!)];
  });
}

/** `at` is the time of the arrival. */
export type ReceivedEvent = { name: string; data: any; at: number };

/** Gives each event as soon as it is there. Leaving the loop closes the connection. */
export function openStream(url: string, signal?: AbortSignal): Promise<AsyncIterable<ReceivedEvent>> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(url, { agent: false, signal }, (incoming) => resolve(readEvents(incoming)));
    outgoing.on("error", reject);
    outgoing.end();
  });
}

async function* readEvents(incoming: IncomingMessage): AsyncGenerator<ReceivedEvent> {
  let text = "";
  for await (const chunk of incoming.setEncoding("utf8")) {
    text += chunk;
    const end = text.lastIndexOf("\n\n") + 2;
    if (end < 2) continue;
    const at = Date.now();
    for (const [name, data] of parseEvents(text.slice(0, end))) yield { name, data, at };
    text = text.slice(end);
  }
}

export function parseCookie(header: string): Cookie {
  const [first = "", ...attributes] = header.split("; ");
  const split = (part: string): [string, string | true] => {
    const at = part.indexOf("=");
    return at < 0 ? [part, true] : [part.slice(0, at), part.slice(at + 1)];
  };
  const [name, value] = split(first);
  const cookie: Cookie = { name, value: String(value) };
  for (const attribute of attributes) {
    const [key, value] = split(attribute);
    const lower = key.toLowerCase();
    cookie[lower] = lower === "samesite" ? String(value).toLowerCase() : value;
  }
  return cookie;
}
