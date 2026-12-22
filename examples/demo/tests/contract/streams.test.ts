import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { runtimes } from "../../lib/calls";
import { expectStopped, ticksLog, uniqueId } from "../ticks";
import { openStream, parseEvents, send } from "./http";
import { cachedUrl, servers } from "./servers";

// What contract.test.ts cannot see, because it reads whole responses: when something happens.

const targets = servers.flatMap((server) => runtimes.map((runtime) => ({ ...server, runtime })));

describe.concurrent.each(targets)("$mode, $runtime", ({ mode, url, runtime }) => {
  const ticks = (id: string, query: string) => `${url}/api/${runtime}/lab/ticks?id=${id}&${query}`;

  // The retry is for a machine that hangs for 500 ms. A server that buffers fails every time.
  test("chunks arrive when they are produced", { retry: 2 }, async () => {
    const id = uniqueId("progress");
    const events = await openStream(ticks(id, "every=250"));
    const received: { index: number; producedAt: number; at: number }[] = [];
    for await (const { data, at } of events) {
      received.push({ index: data.index, producedAt: data.at, at });
      if (received.length === 6) break;
    }
    await expectStopped(mode, runtime, id, received.at(-1)!.at);
    expect(received.map(({ index }) => index)).toEqual([0, 1, 2, 3, 4, 5]);
    // A chunk is here before the server produces the one after the next.
    for (const [i, { at }] of received.slice(0, -2).entries()) expect(at).toBeLessThan(received[i + 2]!.producedAt);
  });

  test("a heartbeat keeps a quiet stream open", async () => {
    const events = await openStream(`${url}/api/${runtime}/lab/quiet`);
    const names: string[] = [];
    for await (const { name } of events) names.push(name);
    expect(names).toEqual(["data", ":", "data", "done"]);
  });

  test.each([
    { what: "a stream that is sending", query: "every=20" },
    { what: "a silent stream", query: "limit=2" },
  ])("closing the connection stops $what", async ({ what, query }) => {
    const id = uniqueId(what);
    const events = await openStream(ticks(id, query));
    let leftAt = 0;
    for await (const { data } of events) {
      if (data.index < 1) continue;
      leftAt = Date.now();
      break;
    }
    await expectStopped(mode, runtime, id, leftAt);
  });

  test("closing the connection stops a handler that has not sent anything yet", async () => {
    const id = uniqueId("before the first chunk");
    const connection = new AbortController();
    const response = openStream(ticks(id, "limit=0"), connection.signal);
    response.catch(() => {});
    await ticksLog(mode, runtime, id, "started");
    const leftAt = Date.now();
    connection.abort();
    await expect(response).rejects.toThrow("aborted");
    await expectStopped(mode, runtime, id, leftAt);
  });
});

// `next build` with `cacheComponents` prerenders every GET handler that reads nothing from the request.
describe("cacheComponents", () => {
  test("a GET stream is not prerendered", async () => {
    const manifest = await readFile(join(import.meta.dirname, "../../.next/test-cached/prerender-manifest.json"), "utf8");
    const prerendered = Object.keys(JSON.parse(manifest).routes);
    expect(prerendered).toContain("/api/ts/lab/shapes"); // an ordinary handler, so the build does prerender
    expect(prerendered).not.toContain("/api/ts/lab/fixed");
  });

  test.each(runtimes)("a GET stream works, with %s", async (runtime) => {
    const { status, text } = await send(cachedUrl!, { path: `/api/${runtime}/lab/fixed` });
    expect(status).toBe(200);
    expect(parseEvents(text)).toEqual([...[0, 1, 2].map((index) => ["data", { index }]), ["done", {}]]);
  });
});
