import { Agent } from "node:http";
import { describe, expect, test } from "vitest";
import { form, formOfSize, type Request, send } from "./http";
import { servers } from "./servers";

// The SDKs answer before they have read a body that they do not need. These tests are about the
// connection, which contract.test.ts leaves out by using a new one for each request.

const targets = servers.flatMap((server) => (["go", "ts"] as const).map((runtime) => ({ ...server, runtime })));
const JSON_TYPE = { "content-type": "application/json" };
const MEGABYTE = 1024 * 1024;

describe.each(targets)("$mode, $runtime", ({ mode, url, runtime }) => {
  // If the client is still sending when the server closes, it may lose the response. How often is
  // up to the operating system, so this only reports it.
  test.each([300_000, MEGABYTE + 1, 8 * MEGABYTE])("a body of %i bytes gets 413 or a closed connection", async (size) => {
    const counts: Record<string, number> = {};
    for (let i = 0; i < 50; i++) {
      const request = { method: "POST", path: `/api/${runtime}/lab/limit`, headers: JSON_TYPE, body: Buffer.alloc(size, " ") };
      const outcome = await send(url, request).then(
        ({ status }) => String(status),
        (error) => error.code ?? error.message,
      );
      counts[outcome] = (counts[outcome] ?? 0) + 1;
    }
    console.log(`413 of 50, ${mode}, ${runtime}, ${size} bytes: ${JSON.stringify(counts)}`);
    expect(["413", "EPIPE", "ECONNRESET"]).toEqual(expect.arrayContaining(Object.keys(counts)));
  });

  // Browsers, `fetch` in Node, and reverse proxies send the next request on the same connection.
  test.each<{ name: string; request: Request; status: number }>([
    { name: "PAYLOAD_TOO_LARGE", request: { method: "POST", path: "/lab/limit", headers: JSON_TYPE }, status: 413 },
    { name: "CROSS_ORIGIN_REQUEST", request: { method: "POST", path: "/lab/echo", headers: { ...JSON_TYPE, "sec-fetch-site": "cross-site" } }, status: 403 },
    { name: "an operation without a body", request: { method: "DELETE", path: "/lab/reply" }, status: 204 },
    { name: "a form that is too large", request: formOfSize("/lab/upload", 10 * MEGABYTE + 1), status: 413 },
    { name: "a form that is too large, chunked", request: formOfSize("/lab/upload/success", 6 * MEGABYTE, true), status: 413 },
    { name: "a form with a wrong content type", request: { ...formOfSize("/lab/upload", MEGABYTE), headers: JSON_TYPE }, status: 415 },
    { name: "a form that is cut off by proxy.ts", request: formOfSize("/lab/big/proxied", 12 * MEGABYTE), status: 400 },
    { name: "a form that is not valid", request: form("/lab/upload", [], () => Buffer.alloc(MEGABYTE)), status: 400 },
  ])("the next request works after $name", async ({ request, status }) => {
    const outcomes: string[] = [];
    for (let i = 0; i < 3; i++) {
      const agent = new Agent({ keepAlive: true, maxSockets: 1 });
      try {
        const first = { ...request, path: `/api/${runtime}${request.path}`, body: request.body ?? Buffer.alloc(MEGABYTE + 1, " ") };
        const answer = await send(url, first, agent).then((response) => response.status, (error) => error.code);
        // A closed connection is visible to the client, so it opens a new one.
        if (answer !== "EPIPE" && answer !== "ECONNRESET") expect(answer).toBe(status);
        // Always the TypeScript route: what counts is the connection.
        const next = send(url, { path: "/api/ts/docs", timeout: 2000 }, agent);
        outcomes.push(await next.then((response) => String(response.status), (error) => error.message));
      } finally {
        agent.destroy();
      }
    }
    expect(outcomes).toEqual(Array(3).fill("200"));
  });
});
