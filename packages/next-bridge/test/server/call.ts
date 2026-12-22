import { NextRequest } from "next/server";

type Handler = (request: NextRequest, context: { params: Promise<any> }) => Promise<Response>;
type Init = ConstructorParameters<typeof NextRequest>[1] & { url?: string; params?: object };

/** Calls a handler the way Next.js does. A Node server always sets Host. */
export function call(handler: Handler, { url = "/api/x", params = {}, ...init }: Init = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has("host")) headers.set("host", "app.test");
  return handler(new NextRequest(new URL(url, "http://app.test"), { ...init, headers }), { params: Promise.resolve(params) });
}

/** Options for a request with a JSON body. A string is sent as is. */
export function json(body: unknown, method = "POST"): Init {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  };
}
