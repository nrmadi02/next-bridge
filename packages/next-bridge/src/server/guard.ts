import { ErrBadRequest, ErrCrossOrigin, ErrPayloadTooLarge, ErrUnsupportedMediaType } from "./errors";

/** Throws if `origin` is not of the form "scheme://host[:port]". Same check as Go's AddTrustedOrigin. */
export function assertOrigin(origin: string): void {
  if (!/^[a-z][a-z0-9+.-]*:\/\/[^/?#\s]+$/i.test(origin)) {
    throw new TypeError(`Invalid trusted origin ${JSON.stringify(origin)}. Use "scheme://host[:port]" without a path.`);
  }
}

/**
 * Port of `http.CrossOriginProtection.Check` from the Go standard library. Requests with neither
 * header do not come from a browser, or come from the same origin, and are allowed.
 */
export function checkOrigin(request: Request, trusted: readonly string[]): void {
  // Checked first, so that a GET handler that reads no request data can still be prerendered.
  if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return;

  const site = request.headers.get("sec-fetch-site");
  if (site === "same-origin" || site === "none") return;

  const origin = request.headers.get("origin");
  if (!site) {
    if (!origin) return;
    // Not `new URL(origin).host`: Go compares the text as sent, without dropping default ports.
    const host = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#]*@)?([^/?#]+)/i.exec(origin)?.[1];
    if (host !== undefined && host === request.headers.get("host")) return;
  }

  if (origin && trusted.includes(origin)) return;
  throw ErrCrossOrigin.new("Cross-origin request rejected");
}

/**
 * Checks size and content type of the body, in that order. Returns `undefined` if there is no body.
 * Then the content type does not matter either.
 */
export async function readBody(
  request: Request,
  maxBodySize: number,
  mediaType: string,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (Number(request.headers.get("content-length")) > maxBodySize) throw tooLarge(maxBodySize);

  let bytes: Uint8Array<ArrayBuffer> | undefined;
  try {
    bytes = await readBytes(request, maxBodySize);
  } catch {
    throw ErrBadRequest.new("The request body could not be read");
  }
  if (bytes === undefined) throw tooLarge(maxBodySize);
  if (bytes.length === 0) return undefined;

  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== mediaType) {
    throw ErrUnsupportedMediaType.new(`The request body must have content type ${mediaType}`);
  }
  return bytes;
}

/** Returns `undefined` if there is no body. */
export async function readJson(request: Request, maxBodySize: number): Promise<unknown> {
  const bytes = await readBody(request, maxBodySize, "application/json");
  if (!bytes) return undefined;
  try {
    // `ignoreBOM` keeps a byte order mark in the text, so that it is rejected, as in the Go SDK.
    return JSON.parse(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
  } catch {
    throw ErrBadRequest.new("The request body is not valid JSON");
  }
}

function tooLarge(limit: number): Error {
  return ErrPayloadTooLarge.new(`The request body is larger than ${limit} bytes`);
}

/** Reads the body, or returns `undefined` as soon as it is larger than `limit`. */
async function readBytes(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (request.body === null) return new Uint8Array();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      // Not awaited: the result does not matter, and a source may never settle it.
      reader.cancel().catch(() => {});
      return undefined;
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
