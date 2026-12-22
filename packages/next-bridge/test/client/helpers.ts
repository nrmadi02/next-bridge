import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { HandlerTypes, Manifest, ManifestOperation } from "../../src/codegen/ir";

/** Reads the manifest of a fixture in test/fixtures/ir. */
export function fixture(name: string): Manifest {
  const url = new URL(`../fixtures/ir/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")).manifest;
}

export function manifestOf(
  operations: Record<string, Partial<ManifestOperation>>,
  options: Partial<Manifest> = {},
): Manifest<any> {
  const defaults = { kind: "json", method: "GET", segments: ["api"], input: "none", body: false };
  return {
    version: 1,
    basePath: "",
    trailingSlash: false,
    ...options,
    operations: Object.fromEntries(
      Object.entries(operations).map(([id, op]) => [id, { ...defaults, ...op } as ManifestOperation]),
    ),
  };
}

export type Received = Pick<IncomingMessage, "method" | "url" | "headers"> & {
  body: string;
  form: () => Promise<FormData>;
};
type Handler = (response: ServerResponse, request: Received) => void;

/** A real HTTP server. `handle` is replaced by each test; `requests` lists what arrived. */
export class TestServer {
  requests: Received[] = [];
  handle: Handler = (response) => json(response, 200, null);
  #server: Server | undefined;

  async start(): Promise<void> {
    this.#server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      const { method, url, headers } = request;
      const form = () =>
        new Response(bytes, { headers: { "content-type": headers["content-type"] ?? "" } }).formData();
      const received = { method, url, headers, body: bytes.toString(), form };
      this.requests.push(received);
      this.handle(response, received);
    });
    await new Promise<void>((resolve) => this.#server?.listen(0, "127.0.0.1", resolve));
  }

  get port(): number {
    return (this.#server?.address() as AddressInfo).port;
  }
  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }
  get last(): Received {
    const request = this.requests.at(-1);
    if (!request) throw new Error("no request was received");
    return request;
  }

  reset(): void {
    this.requests = [];
    this.handle = (response) => json(response, 200, null);
  }
  stop(): void {
    this.#server?.closeAllConnections();
    this.#server?.close();
  }
}

export function json(
  response: ServerResponse,
  status: number,
  value: unknown,
  headers: Record<string, string | string[]> = {},
): void {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(value));
}

/** Returns what the promise rejects with. */
export async function rejection(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the promise to reject");
}

export type Types<T extends Partial<HandlerTypes>> = Omit<
  { params: {}; query: {}; form: {}; body: undefined; output: null; errors: {} },
  keyof T
> &
  T;
