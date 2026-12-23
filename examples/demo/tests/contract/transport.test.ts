import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, test } from "vitest";
import { generate } from "../../lib/files";
import { expected as expectedCalls } from "../e2e/expected";
import { expectStopped, serverLog, ticksLog, uniqueId } from "../ticks";
import { type Case, type Expected, expectedFor, groups, type Mode } from "./cases";
import { checksum, type Cookie, send, type StreamEvent } from "./http";
import { abortJob, copyPost, type From, newId, type Prepared, prepare, type Ran, run, type Transport } from "./jobs";
import { brokenDownloads, exchangedFiles, stoppedFiles, stoppedStreams, UNREAD, unreadBodies } from "./lists";
import { cachedUrl, servers } from "./servers";

// The same cases as over HTTP, called with the server client, with and without `direct`. Both must give the
// same result, and only the client without `direct` may make a request.

const all = [...servers.map((server) => ({ ...server, expect: server.mode })), { mode: "cached", url: cachedUrl!, expect: "prod" as Mode }];
const targets = all.flatMap((server) => (["Server Component", "Server Action"] as From[]).map((from) => ({ ...server, from })));
const transports: Transport[] = ["http", "direct"];

/** Headers of the connection, which a direct call does not have, and those that Next.js adds to it. */
const CONNECTION = ["connection", "content-encoding", "content-length", "date", "keep-alive", "transfer-encoding", "vary"];
/** `Host` is not part of a call: `fetch` ignores it, so the result is another one. Tested on its own below. */
const NOT_A_CALL = "Origin equals Host";
const WARNING = "next-bridge: ts.lab.cookies.set set cookies (probe) that were ignored";
const ID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/;

const input = (operation: string, kind: Prepared["kind"], values: object): Prepared => ({ operation, kind, input: { ...values }, headers: {} });
const both = <T>(call: (transport: Transport) => Promise<T>) => Promise.all(transports.map(call)) as Promise<[http: T, direct: T]>;

beforeAll(async () => {
  // The first call fills the folder with the posts, which `copyPost` needs.
  await Promise.all(all.map(({ url }) => send(url, { path: "/api/ts/posts", timeout: 60_000 })));
}, 120_000);

describe.concurrent.each(targets)("$mode, $from", ({ expect: mode, from, ...server }) => {
  for (const [group, cases] of Object.entries(groups)) {
    // Within a group, one after the other: "remove again" needs "remove".
    describe(group, { concurrent: false }, () => {
      const copies: Record<Transport, Map<string, string>> = { http: new Map(), direct: new Map() };

      test.for(cases.filter(({ name }) => name !== NOT_A_CALL))("$name", async (item, { expect }) => {
        const [http, direct] = await both(async (transport) => {
          const { request, original, copy } = await withCopy(server.mode, item, copies[transport]);
          const ran = await attempt(item.mayBreak && transport === "http", () => run(server, from, prepare(request), { transport }));
          return copy ? replaceId(ran, copy, original) : ran;
        });
        const expected = expectedFor(item, "ts", mode);
        for (const [what, ran] of [["HTTP", http], ["direct", direct]] as const) {
          expect.soft(seen(ran, expected), what).toEqual(expected);
          expect.soft(ran.page.status, `${what}, the page`).toBe(200);
        }
        expect.soft(comparable(direct)).toEqual(comparable(http));

        // In an action, the cookies reach the browser. While a page renders, they cannot.
        expect.soft(direct.page.cookies.map(withoutClock)).toEqual(http.page.cookies.map(withoutClock));
        const names = from === "Server Action" ? (expected.cookies ?? []).map(({ name }) => name) : [];
        expect.soft(direct.page.cookies.map(({ name }) => name)).toEqual(names);

        expect.soft(http.requests.map((line) => line.split(/[ ?]/, 2).join(" "))).toEqual([expect.stringMatching(`^${item.request.method ?? "GET"} /api/ts/`)]);
        expect.soft(direct.requests).toEqual([]);
      });
    });
  }

  describe("bodies that are not read to the end", () => {
    test.each(unreadBodies)("$name", async ({ name, request, status }) => {
      const call = prepare({ ...request, body: request.body ?? UNREAD });
      const [http, direct] = await both((transport) => attempt(transport === "http", () => run(server, from, call, { transport })));
      expect(http.status).toBe(status);
      // Accepted in the design: only HTTP goes through proxy.ts, which cuts off this body.
      if (name.includes("proxy.ts")) {
        expect(http.error?.code).toBe("BAD_REQUEST");
        expect(http.headers["x-proxied"]).toBe("yes");
        expect(direct).toMatchObject({ status: 200, body: { filename: "big.bin" } });
        expect(direct.headers).not.toHaveProperty("x-proxied");
      } else {
        expect(comparable(direct)).toEqual(comparable(http));
      }
      expect(direct.requests).toEqual([]);
    });
  });

  test.for(["go", "ts"] as const)("every kind of operation, in %s", async (runtime, { expect }) => {
    const [http, direct] = await both((transport) => run(server, from, { all: "calls" }, { transport, runtime }));
    expect.soft(http.result).toEqual(JSON.parse(JSON.stringify(expectedCalls)));
    expect.soft(direct.result).toEqual(http.result);
    expect.soft(http.requests.length).toBeGreaterThanOrEqual(20);
    // The same client sends the operations in Go over HTTP.
    if (runtime === "go") expect.soft(direct.requests.map(withoutIds)).toEqual(http.requests.map(withoutIds));
    else expect.soft(direct.requests).toEqual([]);
  });

  test("files that the client sends and receives", async () => {
    const [http, direct] = await both((transport) => run(server, from, { all: "files" }, { transport }));
    expect(http.result).toEqual(JSON.parse(JSON.stringify(exchangedFiles)));
    expect(direct.result).toEqual(http.result);
    expect(direct.requests).toEqual([]);
  });

  test("a download of 50 MB", async () => {
    const [http, direct] = await both((transport) => run(server, from, input("lab.download.open", "file", { kind: "whole", size: 50_000_000 }), { transport }));
    expect(http.body).toEqual(checksum(generate(50_000_000)));
    expect(comparable(direct)).toEqual(comparable(http));
  });

  test.each(brokenDownloads)("$kind after $size bytes of $type", async (query) => {
    const [http, direct] = await both((transport) => run(server, from, input("lab.download.open", "file", query), { transport }));
    expect(http).toMatchObject({ status: 200, error: { code: "NETWORK_ERROR", status: 200 } });
    expect(comparable(direct)).toEqual(comparable(http));
    expect(JSON.stringify(direct.error)).not.toContain("secret detail");
  });

  test("a stream with a heartbeat", async () => {
    const [http, direct] = await both((transport) => run(server, from, input("lab.quiet.rest", "stream", {}), { transport }));
    for (const ran of [http, direct]) expect(ran).toMatchObject({ status: 200, chunks: [{}, {}] });
    for (const ran of [http, direct]) expect(ran.error).toBeUndefined();
  });

  describe.each(transports)("%s", (transport) => {
    // The retry is for a machine that hangs, as in streams.test.ts.
    test("chunks arrive when they are produced", { retry: 2 }, async () => {
      const id = uniqueId("progress");
      const call: Prepared = { ...input("lab.ticks.watch", "stream", { id, every: 250 }), stop: "break", chunks: 6 };
      const { chunks, leftAt } = await run(server, from, call, { transport });
      await expectStopped(server.mode, "ts", id, leftAt);
      const received = chunks as { data: { index: number; at: number }; at: number }[];
      expect(received.map(({ data }) => data.index)).toEqual([0, 1, 2, 3, 4, 5]);
      for (const [i, { at }] of received.slice(0, -2).entries()) expect(at).toBeLessThan(received[i + 2]!.data.at);
    });

    describe.each(stoppedStreams)("$what", ({ what, query }) => {
      test.each(["break", "abort"] as const)("%s stops the handler", async (stop) => {
        const id = uniqueId(`${stop} ${what}`);
        const values = { id, ...Object.fromEntries(new URLSearchParams(query)) };
        const ran = await run(server, from, { ...input("lab.ticks.watch", "stream", values), stop }, { transport });
        expect(ran.chunks.length).toBeGreaterThanOrEqual(2);
        expect(ran.error?.name).toBe(stop === "abort" ? "AbortError" : undefined);
        await expectStopped(server.mode, "ts", id, ran.leftAt);
      });
    });

    test.each([
      ...stoppedFiles.map(({ what, size }) => ({ what, call: input("lab.download.open", "file", { kind: "endless", size }) })),
      { what: "a file that has not sent anything yet", call: input("lab.download.open", "file", { kind: "endless" }) },
      { what: "a stream that has not sent anything yet", call: input("lab.ticks.watch", "stream", { limit: 0 }) },
    ])("abort stops $what", async ({ what, call }) => {
      const id = uniqueId(what);
      const jobId = newId();
      const running = run(server, from, { ...call, input: { ...call.input, id }, stop: "file" }, { transport, id: jobId });
      running.catch(() => {});
      await ticksLog(server.mode, "ts", id, "started");
      await abortJob(server.mode, jobId);
      const ran = await running;
      expect(ran.error?.name).toBe("AbortError");
      await expectStopped(server.mode, "ts", id, ran.leftAt);
    });

    test("a signal that is aborted before the call", async () => {
      const id = uniqueId("aborted before");
      for (const call of [input("lab.ticks.watch", "stream", { id }), input("lab.download.open", "file", { kind: "endless", id })]) {
        const ran = await run(server, from, { ...call, stop: "before" }, { transport });
        expect(ran.error?.name).toBe("AbortError");
        expect(ran.requests).toEqual([]);
      }
      await expect(ticksLog(server.mode, "ts", id, "started", 500)).rejects.toThrow("does not say");
    });
  });
});

// Only here are cases that contract.test.ts does not have.
describe.each(targets)("cookies, $mode, $from", ({ expect: mode, from, ...server }) => {
  test.each(["00ff17ab", "+/8tX3+/YQ==", "ü ✓"])("%s", async (value) => {
    const set = { ...input("lab.cookies.set", "json", { body: { value } }) };
    const warnings = async () => (await readFile(serverLog(server.mode), "utf8")).split(WARNING).length - 1;
    for (const transport of transports) {
      const before = await warnings();
      const { status, error, cookies, page } = await run(server, from, set, { transport });
      expect({ status, error, cookies }).toEqual({ status: 204, error: undefined, cookies: [{ name: "probe", value: encodeURIComponent(value), path: "/" }] });
      expect(page.status).toBe(200);
      // While a page renders, the cookie is lost. The page works, and only the developer gets to know.
      expect(page.cookies).toEqual(from === "Server Action" ? cookies : []);
      const expectedWarnings = from === "Server Component" && mode === "dev" ? 1 : 0;
      await expect.poll(async () => (await warnings()) - before).toBe(expectedWarnings);
    }
  });

  test("the cookies of the visitor are forwarded, and an explicit header wins", async () => {
    const [read, explicit] = [input("lab.cookies.get", "json", {}), { ...input("lab.cookies.get", "json", {}), headers: { cookie: "probe=explicit" } }];
    for (const transport of transports) {
      expect((await run(server, from, read, { transport, cookie: "a=1; probe=visitor" })).body).toEqual({ value: "visitor" });
      expect((await run(server, from, read, { transport })).body).toEqual({ value: null });
      expect((await run(server, from, explicit, { transport, cookie: "probe=visitor" })).body).toEqual({ value: "explicit" });
    }
  });
});

describe.each(targets)("$mode, $from", ({ from, ...server }) => {
  const host = prepare(groups.origins!.find(({ name }) => name === NOT_A_CALL)!.request);
  test.each(transports)("%s ignores a Host header of the caller", async (transport) => {
    expect((await run(server, from, host, { transport })).error?.code).toBe("CROSS_ORIGIN_REQUEST");
  });

  // The handler never waits, so a direct call has to give the timer that aborts it a chance to run.
  test.each(transports)("%s: an abort stops a file that is produced without a pause", async (transport) => {
    const id = uniqueId("a file that is sending");
    const call = input("lab.download.open", "file", { kind: "whole", size: 100_000_000, id });
    const { leftAt } = await run(server, from, { ...call, stop: "response" }, { transport });
    await expectStopped(server.mode, "ts", id, leftAt);
  });
});

/** The outcome in the form of cases.ts, with only the headers that the case names. */
function seen(ran: Ran, expected: Expected): Expected {
  const names = Object.keys(expected.headers ?? {});
  const { code, message, data } = ran.error ?? {};
  const failure = ran.error && (code ? { code, message, ...(data !== undefined && { data }) } : ran.error);
  const isStream = ran.headers["content-type"] === "text/event-stream";
  const events: StreamEvent[] = ran.chunks.map(({ data }) => ["data", data]);
  return {
    status: ran.status ?? 0,
    body: isStream ? [...events, failure ? ["error", failure] : ["done", {}]] : (failure ?? ran.body),
    headers: Object.fromEntries(names.map((name) => [name, ran.headers[name]])),
    cookies: ran.cookies,
  };
}

/** Everything that must be the same in both transports. */
function comparable({ status, headers, cookies, body, chunks, file, error }: Ran) {
  // Accepted in the design: with cacheComponents, HTTP answers some GET requests from a prerendered response.
  const ignored = headers["x-nextjs-cache"] ? [...CONNECTION, "x-nextjs-cache", "cache-control"] : CONNECTION;
  const others = Object.fromEntries(Object.entries(headers).filter(([name]) => !ignored.includes(name)));
  const text = JSON.stringify({ status, headers: others, cookies, body, chunks: chunks.map(({ data }) => data), file, error });
  // A new post has a new ID, and the time is now.
  return JSON.parse(text.replace(/"(id|x-post-id)":"[^"]*"/g, '"$1":"-"').replace(/"(createdAt|editedAt)":"[^"]*"/g, '"$1":"-"'));
}

/** Next.js adds `Expires` to a cookie with `Max-Age`. It depends on the second in which the call was made. */
function withoutClock({ expires, ...cookie }: Cookie): object {
  if (expires === undefined || cookie["max-age"] === undefined) return { ...cookie, expires };
  // `Max-Age=0` gives a date in the past.
  const difference = Date.parse(String(expires)) - (Date.now() + Number(cookie["max-age"]) * 1000);
  return { ...cookie, expires: cookie["max-age"] === "0" ? difference <= 0 : Math.abs(difference) < 60_000 };
}

const withoutIds = (line: string) => line.replace(ID, "ID");

/** The server may close the connection before the body is sent. Only over HTTP, see large-bodies.test.ts. */
async function attempt(mayBreak: boolean | undefined, call: () => Promise<Ran>): Promise<Ran> {
  for (let attempt = 1; ; attempt++) {
    const ran = await call();
    if (!mayBreak || ran.error?.code !== "NETWORK_ERROR" || attempt === 10) return ran;
  }
}

/** The posts that a case changes. */
const CHANGED = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];

async function withCopy(mode: string, { request }: Case, copies: Map<string, string>) {
  const original = CHANGED.find((id) => request.path.includes(id));
  if (!original) return { request };
  const copy = copies.get(original) ?? (await copyPost(mode, original));
  copies.set(original, copy);
  return { request: { ...request, path: request.path.replace(original, copy) }, original, copy };
}

const replaceId = (ran: Ran, copy: string, original: string): Ran => JSON.parse(JSON.stringify(ran).replaceAll(copy, original));
