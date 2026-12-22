import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { type IncomingMessage, request as httpRequest } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createClient } from "next-go-bridge/client";
import { beforeAll, describe, expect, test } from "vitest";
import { manifest } from "../../.next-bridge/generated/manifest.client";
import { runtimes } from "../../lib/calls";
import { generate } from "../../lib/files";
import { expectStopped, ticksLog, uniqueId } from "../ticks";
import { checksum, form, formOfSize, send } from "./http";
import { cachedUrl, servers, temporaryFolder } from "./servers";

// What contract.test.ts cannot see, because it reads whole responses: connections that break, the time at
// which something happens, and what stays on the disk.

const targets = servers.flatMap((server) => runtimes.map((runtime) => ({ ...server, runtime })));
const MEGABYTE = 1024 * 1024;

/** The browser client. An absolute `basePath` lets one process call several servers. */
const clientFor = (url: string) => createClient({ ...manifest, basePath: url });
beforeAll(() => {
  Object.assign(globalThis, { location: { href: "http://client.invalid" } });
});

describe.concurrent.each(targets)("$mode, $runtime", ({ mode, url, runtime }) => {
  const download = (kind: string, query: Record<string, string | number>) =>
    `/api/${runtime}/lab/download/${kind}?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]))}`;

  test("a download of 50 MB is sent while it is produced", async () => {
    const id = uniqueId("large");
    const size = 50_000_000;
    const response = await open(url + download("whole", { size, id }));
    const hash = createHash("sha256");
    let received = 0;
    let resumedAt = 0;
    for await (const chunk of response) {
      // The server waits as well, because the buffers on the way are much smaller than the file.
      if (received === 0) await sleep(300);
      resumedAt ||= Date.now();
      received += chunk.length;
      hash.update(chunk);
    }
    expect({ size: received, sha256: hash.digest("hex") }).toEqual(checksum(generate(size)));
    const { at, reason } = await ticksLog(mode, runtime, id, "stopped");
    expect(reason).toBe("end of the file");
    expect(at).toBeGreaterThan(resumedAt);
  });

  // Next.js compresses text if the client accepts it. The first size fails right after the first chunk.
  describe.each([
    { kind: "error", type: "application/octet-stream", size: 1000 },
    { kind: "error", type: "application/octet-stream", size: 5_000_000 },
    { kind: "error", type: "text/plain", size: 1000 },
    { kind: "error", type: "text/plain", size: 5_000_000 },
    { kind: "panic", type: "text/plain", size: 100_000 },
  ])("$kind after $size bytes of $type", ({ kind, type, size }) => {
    test.each(["identity", "gzip"])("breaks the connection, with Accept-Encoding: %s", async (encoding) => {
      const raw = await receive(url, download(kind, { type, size }), encoding);
      const [head = "", ...rest] = raw.toString("latin1").split("\r\n\r\n");
      const body = rest.join("\r\n\r\n");
      const encoded = /^content-encoding: gzip$/im.test(head);
      console.log(`broken download: ${mode}, ${runtime}, ${kind}, ${type}, ${encoding}: ${size} bytes, client got ${raw.length}, gzip: ${encoded}`);
      // Without anything, the client sees a closed connection. Otherwise the end must be recognizable as wrong.
      if (raw.length === 0) return;
      expect(head).toMatch(/^HTTP\/1\.1 200 /);
      expect(head).toMatch(/^transfer-encoding: chunked$/im);
      expect(head).not.toMatch(/^content-length:/im);
      expect(body).not.toMatch(/(^|\r\n)0\r\n$/);
      expect(raw.toString("latin1")).not.toMatch(/\r\n0\r\n\r\n$/);
      if (encoding === "gzip" && type === "text/plain" && size > 1_000_000) expect(encoded).toBe(true);
    });

    test("is NETWORK_ERROR in the client", async () => {
      const { open } = clientFor(url)[runtime].lab.download;
      const result = await open.safe({ kind, type, size });
      expect(result.ok ? result.data.blob.size : result.error.code).toBe("NETWORK_ERROR");
    });
  });

  test.each([
    { what: "a file that is sending", size: 2 ** 31 - 1 },
    { what: "a silent file", size: 1000 },
  ])("closing the connection stops $what", async ({ what, size }) => {
    const id = uniqueId(what);
    const response = await open(url + download("endless", { size, id }));
    for await (const _ of response) break; // also closes the connection
    await expectStopped(mode, runtime, id, Date.now());
  });

  test("closing the connection stops a file that has not sent anything yet", async () => {
    const id = uniqueId("file before the first byte");
    const connection = new AbortController();
    const response = open(url + download("endless", { id }), connection.signal);
    response.catch(() => {});
    await ticksLog(mode, runtime, id, "started");
    const leftAt = Date.now();
    connection.abort();
    await expect(response).rejects.toThrow("aborted");
    await expectStopped(mode, runtime, id, leftAt);
  });

  test("the client sends and receives files", async () => {
    const { lab } = clientFor(url)[runtime];
    const content = generate(1_500_000);
    const result = await lab.upload.send({
      title: "client",
      count: 2,
      flag: false,
      tags: ["b", "a"],
      file: new File([content], 'Größe "1".bin', { type: "application/x-demo" }),
      photos: [new Blob(["x"]), new File([], "empty.txt")],
    });
    expect(result).toEqual({
      title: "client",
      note: null,
      count: 2,
      flag: false,
      tags: ["b", "a"],
      file: { filename: 'Größe "1".bin', contentType: "application/x-demo", ...checksum(content) },
      extra: null,
      photos: [
        // `FormData` gives a Blob this name, and files without a type this type.
        { filename: "blob", contentType: "application/octet-stream", ...checksum(Buffer.from("x")) },
        { filename: "empty.txt", contentType: "application/octet-stream", ...checksum(Buffer.from("")) },
      ],
    });

    const name = '../Größe "1"\r\n.txt';
    const { blob, filename, contentType } = await lab.download.open({ kind: "whole", size: 1_500_000, name, type: "text/plain" });
    expect({ filename, contentType }).toEqual({ filename: name, contentType: "text/plain" });
    expect(checksum(new Uint8Array(await blob.arrayBuffer()))).toEqual(checksum(content));

    const unnamed = await lab.download.open("whole");
    expect({ ...unnamed, blob: unnamed.blob.size }).toEqual({ filename: undefined, contentType: "application/octet-stream", blob: 0 });
    const failed = await lab.download.open.safe({ kind: "domain" });
    expect(failed).toMatchObject({ ok: false, error: { code: "OUT_OF_STOCK", status: 409, data: { available: 2 } } });
  });

  test("proxy.ts cuts off a form of 12 MB, and the message says how to change that", async () => {
    const through = async (via: string, size: number) => {
      const { status, headers, text } = await send(url, formOfSize(`/api/${runtime}/lab/big/${via}`, size));
      return { status, proxied: headers["x-proxied"], body: JSON.parse(text) };
    };
    const [small, large, direct] = await Promise.all([
      through("proxied", 9 * MEGABYTE),
      through("proxied", 12 * MEGABYTE),
      through("direct", 12 * MEGABYTE),
    ]);
    expect(small).toMatchObject({ status: 200, proxied: "yes" });
    expect(large).toEqual({
      status: 400,
      proxied: "yes",
      body: { code: "BAD_REQUEST", message: expect.stringContaining("experimental.proxyClientMaxBodySize") },
    });
    expect(direct).toMatchObject({ status: 200, proxied: undefined });
    expect(direct.body.size).toBeGreaterThan(small.body.size);
  });
});

describe.concurrent.each(servers)("temporary files of Go, $mode", ({ mode, url }) => {
  const uploads = async () => (await readdir(temporaryFolder(mode))).filter((name) => name.startsWith("next-bridge-"));
  const file = (size: number) => [{ name: "file", filename: "a", value: Buffer.alloc(size, 1) }];

  // One after the other, so that each one knows which file is its own.
  test("are removed after every request", async () => {
    for (const { kind, ending, size, expected } of [
      { kind: "success", ending: "ends", size: 2 * MEGABYTE, expected: 200 },
      { kind: "error", ending: "ends", size: 2 * MEGABYTE, expected: 500 },
      { kind: "panic", ending: "ends", size: 2 * MEGABYTE, expected: 500 },
      { kind: "success", ending: "ends", size: 4 * MEGABYTE, expected: 413 },
      { kind: "success", ending: "is cut off", size: 2 * MEGABYTE, expected: 400 },
      { kind: "success", ending: "breaks", size: 2 * MEGABYTE, expected: "ECONNRESET" },
    ]) {
      const what = `${kind}, ${size} bytes, the body ${ending}`;
      const before = await uploads();
      const { headers, body } = form("", file(size));
      const { hostname, port } = new URL(url);
      const outgoing = httpRequest({ hostname, port, method: "POST", path: `/api/go/lab/upload/${kind}`, headers, agent: false });
      const status = new Promise((resolve) => {
        outgoing.on("response", (response) => resolve(response.resume().statusCode));
        outgoing.on("error", (error: NodeJS.ErrnoException) => resolve(error.code));
      });

      // Stops in the middle until the file is there. This proves that the test looks in the right place.
      outgoing.write((body as Buffer).subarray(0, 1.5 * MEGABYTE));
      let created: string[] = [];
      for (const deadline = Date.now() + 30_000; created.length === 0; await sleep(10)) {
        if (Date.now() > deadline) throw new Error(`${what}: there is no temporary file`);
        created = (await uploads()).filter((name) => !before.includes(name));
      }
      if (ending === "breaks") outgoing.destroy();
      else outgoing.end((body as Buffer).subarray(1.5 * MEGABYTE, ending === "is cut off" ? -10 : undefined));
      expect(await status, what).toBe(expected);

      const left = async () => (await uploads()).filter((name) => created.includes(name));
      for (const deadline = Date.now() + 5000; Date.now() < deadline && (await left()).length > 0; ) await sleep(20);
      expect(await left(), what).toEqual([]);
    }
  });
});

describe("cacheComponents", () => {
  test("a file that depends on nothing is prerendered", async () => {
    const manifest = await readFile(join(import.meta.dirname, "../../.next/test-cached/prerender-manifest.json"), "utf8");
    expect(Object.keys(JSON.parse(manifest).routes)).toContain("/api/ts/lab/download");
  });

  test.each(runtimes)("files work, with %s", async (runtime) => {
    const { lab } = clientFor(cachedUrl!)[runtime];
    const content = generate(100_000);
    const file = new File([content], "a.bin", { type: "application/x-demo" });
    expect((await lab.upload.send({ title: "t", tags: [], file })).file).toEqual({
      filename: "a.bin",
      contentType: "application/x-demo",
      ...checksum(content),
    });
    for (const result of [await lab.download.fixed(), await lab.download.open({ kind: "whole", size: 100_000, name: "fixed é.bin" })]) {
      expect(result).toMatchObject({ filename: "fixed é.bin", contentType: "application/octet-stream" });
      expect(checksum(new Uint8Array(await result.blob.arrayBuffer()))).toEqual(checksum(content));
    }
    const failed = await lab.download.open.safe({ kind: "error", size: 100_000 });
    expect(failed.ok ? "no error" : failed.error.code).toBe("NETWORK_ERROR");
  });
});

/** Resolves when the headers are there. */
function open(url: string, signal?: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    httpRequest(url, { agent: false, signal }, resolve).on("error", reject).end();
  });
}

/** Everything that the server sends until it closes the connection, without any HTTP client in between. */
function receive(url: string, path: string, encoding: string): Promise<Buffer> {
  const { hostname, port, host } = new URL(url);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = connect(Number(port), hostname);
    socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nAccept-Encoding: ${encoding}\r\n\r\n`);
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.on("error", () => {}); // "close" follows
    socket.on("close", () => resolve(Buffer.concat(chunks)));
    // Next.js closes an idle connection after 5 seconds, so a complete response also ends here. `next dev` may
    // have to compile first.
    socket.setTimeout(30_000, () => {
      socket.destroy();
      reject(new Error(`The connection is still open after ${Buffer.concat(chunks).length} bytes`));
    });
  });
}
