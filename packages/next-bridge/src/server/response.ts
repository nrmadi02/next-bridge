export type CookieOptions = {
  /** Default: "/". */
  path?: string;
  domain?: string;
  expires?: Date;
  /** In seconds. */
  maxAge?: number;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: "strict" | "lax" | "none";
  partitioned?: boolean;
};

/** Changes the response of a successful handler. */
export type HandlerResponse = {
  /** Between 200 and 299; throw an error to send one. Default: 200. Has no effect if the handler returns `undefined`, which is always sent as 204. */
  status(code: number): void;
  /** Content-Type and Content-Length are always overwritten. */
  readonly headers: Headers;
  /** The value is URL-encoded, which is what `request.cookies` expects. */
  setCookie(name: string, value: string, options?: CookieOptions): void;
};

export type ResponseState = {
  res: HandlerResponse;
  toResponse(result: unknown): Response;
  toStreamResponse(events: ReadableStream<Uint8Array>): Response;
};

export function createResponse(): ResponseState {
  const headers = new Headers();
  let status: number | undefined;

  return {
    res: {
      status(code) {
        if (!Number.isInteger(code) || code < 200 || code > 299) {
          throw new RangeError(`The status must be between 200 and 299, not ${code}. To send an error, throw one.`);
        }
        status = code;
      },
      headers,
      setCookie(name, value, options) {
        headers.append("set-cookie", serializeCookie(name, value, options));
      },
    },

    toResponse(result) {
      if (result instanceof Response) {
        throw new TypeError("The handler returned a Response. Return the data itself and use `res` for status and headers.");
      }
      headers.delete("content-type");
      headers.delete("content-length");
      if (result === undefined) return new Response(null, { status: 204, headers });

      const json: string | undefined = JSON.stringify(result);
      if (json === undefined) throw new TypeError(`The handler returned a ${typeof result}, which JSON cannot represent.`);
      if (status === 204 || status === 205) {
        throw new TypeError(`A response with status ${status} has no body, but the handler returned data.`);
      }
      headers.set("content-type", "application/json");
      return new Response(json, { status: status ?? 200, headers });
    },

    toStreamResponse(events) {
      if (status === 204 || status === 205) {
        throw new TypeError(`A response with status ${status} has no body, so it cannot be a stream.`);
      }
      headers.delete("content-length");
      headers.set("content-type", "text/event-stream");
      // "no-transform" also stops Next.js from compressing, which would hold events back.
      headers.set("cache-control", "no-cache, no-transform");
      headers.set("x-accel-buffering", "no");
      return new Response(events, { status: status ?? 200, headers });
    },
  };
}

function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) throw new TypeError(`Invalid cookie name: ${JSON.stringify(name)}`);

  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${attribute("path", options.path ?? "/")}`];
  if (options.domain !== undefined) parts.push(`Domain=${attribute("domain", options.domain)}`);
  if (options.expires !== undefined) parts.push(`Expires=${options.expires.toUTCString()}`);
  if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.trunc(options.maxAge)}`);
  if (options.secure) parts.push("Secure");
  if (options.httpOnly) parts.push("HttpOnly");
  if (options.sameSite !== undefined) parts.push(`SameSite=${options.sameSite}`);
  if (options.partitioned) parts.push("Partitioned");
  return parts.join("; ");
}

/** A ";" would start another attribute, so an untrusted value could change the cookie's scope. */
function attribute(name: string, value: string): string {
  if (/[;\x00-\x1f\x7f]/.test(value)) throw new TypeError(`Invalid cookie ${name}: ${JSON.stringify(value)}`);
  return value;
}
