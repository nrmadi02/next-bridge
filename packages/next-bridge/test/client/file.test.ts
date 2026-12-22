import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../../src/client";
import { parseDisposition } from "../../src/client/file";
import { json, manifestOf, rejection, TestServer } from "./helpers";

const server = new TestServer();
beforeAll(() => server.start());
afterAll(() => server.stop());
beforeEach(() => {
  server.reset();
  vi.stubGlobal("location", new URL(server.url));
});
afterEach(() => vi.unstubAllGlobals());

const api: any = createClient(
  manifestOf({
    upload: { method: "POST", input: "form" },
    ask: { kind: "stream", method: "POST", input: "form" },
    download: { kind: "file", input: "query" },
    convert: { kind: "file", method: "POST", input: "form" },
  }),
);
const attachment = { "content-disposition": 'attachment; filename="a.bin"' };

describe("uploads", () => {
  const file = new File(["é\0"], 'a"é.png', { type: "image/png" });
  const calls: [string, (input: unknown, options?: unknown) => Promise<unknown>][] = [
    ["json", (...args) => api.upload(...args)],
    ["stream", (...args) => api.ask.stream(...args)[Symbol.asyncIterator]().next()],
    ["file", (...args) => api.convert(...args)],
  ];

  it.each(calls)("sends a form from a %s operation", async (kind, call) => {
    server.handle = (response) => {
      if (kind !== "stream") return json(response, 200, 1, attachment);
      response.writeHead(200, { "content-type": "text/event-stream" }).end("event: done\n\n");
    };
    await call({ file, tags: ["a", "b"] }, { headers: { "content-type": "text/plain", "x-a": "1" } });
    expect(server.last.headers["content-type"]).toMatch(/^multipart\/form-data; ?boundary=/);
    expect(server.last.headers["x-a"]).toBe("1");
    const form = await server.last.form();
    expect(form.getAll("tags")).toEqual(["a", "b"]);
    expect(form.get("file")).toMatchObject({ type: "image/png" });
    expect(await (form.get("file") as File).text()).toBe("é\0");
  });

  it("sends a form without fields", async () => {
    await api.upload(undefined, { headers: { "Content-Type": "application/json" } });
    expect(server.last.headers["content-type"]).toMatch(/^multipart\/form-data/);
    expect([...(await server.last.form())]).toEqual([]);
  });
});

describe("downloads", () => {
  it("return the blob, the filename, and the content type", async () => {
    const bytes = Buffer.from([0, 255, 128, 10]);
    server.handle = (response) =>
      response
        .writeHead(200, {
          "content-type": "text/csv; charset=UTF-8",
          "content-disposition": `attachment; filename="_.csv"; filename*=UTF-8''%C3%A9.csv`,
        })
        .end(bytes);
    const file = await api.download({ q: "x" });
    expect(server.last.url).toBe("/api?q=x");
    expect(file).toEqual({
      blob: expect.any(Blob),
      filename: "é.csv",
      contentType: "text/csv; charset=UTF-8",
    });
    expect(Buffer.from(await file.blob.arrayBuffer())).toEqual(bytes);
    expect(await api.download.safe()).toMatchObject({ ok: true, data: { filename: "é.csv" } });
  });

  it("may be empty, inline, and without a name or type", async () => {
    server.handle = (r) => r.writeHead(200, { "content-disposition": "Inline" }).end();
    const file = await api.download();
    expect(file).toMatchObject({ filename: undefined, contentType: "application/octet-stream" });
    expect(file).toHaveProperty("filename");
    expect(file.blob.size).toBe(0);
  });

  it("have url() for GET, and no withMeta", () => {
    expect(api.download.url({ q: "x" })).toBe("/api?q=x");
    expect(() => api.convert.url()).toThrow(/needs a GET operation/);
    expect(api.download.withMeta).toBeUndefined();
  });

  it("read errors as JSON", async () => {
    server.handle = (response) =>
      json(response, 409, { code: "LOCKED", message: "Locked", data: { by: "a" } }, attachment);
    const { ok, error } = await api.download.safe();
    expect(ok).toBe(false);
    expect(error).toMatchObject({ code: "LOCKED", status: 409, data: { by: "a" } });
    expect(api.download.isError(error, "LOCKED")).toBe(true);
    server.handle = (response) => response.writeHead(502).end("<h1>Bad gateway</h1>");
    expect(await rejection(api.download())).toMatchObject({ code: "INVALID_RESPONSE", status: 502 });
  });

  it.each([
    [200, {}],
    [200, { "content-disposition": "form-data; name=attachment" }],
    [200, { "content-disposition": "attachments" }],
    [204, attachment],
  ])("reject status %s with %j", async (status, headers) => {
    const body = status === 204 ? "" : `<p>Login</p>${"x".repeat(500)}`;
    server.handle = (response) => response.writeHead(status, headers).end(body);
    expect(await rejection(api.download())).toMatchObject({
      code: "INVALID_RESPONSE",
      status,
      data: { body: body.slice(0, 200) },
      message: expect.stringContaining("not a file"),
    });
  });
});

describe("interrupted downloads", () => {
  const content = Buffer.from(Array.from({ length: 50_000 }, (_, i) => i).join());
  const start = (encoding: string, framing: string, then: (socket: { destroy(): void }) => void) => {
    const body = encoding === "gzip" ? gzipSync(content) : content;
    server.handle = (response) => {
      response.writeHead(200, {
        ...attachment,
        ...(encoding && { "content-encoding": encoding }),
        ...(framing === "content-length" && { "content-length": body.length }),
      });
      response.write(body.subarray(0, body.length / 2), () => setTimeout(() => then(response), 20));
    };
  };
  const cases = ["", "gzip"].flatMap((encoding) =>
    ["chunked", "content-length"].map((framing) => [encoding, framing] as const),
  );

  it.each(cases)("are a NETWORK_ERROR (%s %s)", async (encoding, framing) => {
    start(encoding, framing, (response) => response.destroy());
    const { ok, error } = await api.download.safe();
    expect(ok).toBe(false);
    expect(error).toMatchObject({ code: "NETWORK_ERROR", status: 200, data: undefined });
    expect(error.cause).toBeInstanceOf(Error);
  });

  it.each(cases)("throw the reason of an abort (%s %s)", async (encoding, framing) => {
    const reason = new Error("page closed");
    const controller = new AbortController();
    start(encoding, framing, () => controller.abort(reason));
    expect(await rejection(api.download.safe(undefined, { signal: controller.signal }))).toBe(reason);
  });
});

describe("Content-Disposition", () => {
  it.each<[string | null, string | undefined | null]>([
    // null: not a file
    [null, null],
    ["", null],
    ["form-data; filename=a", null],
    ["attachment", undefined],
    ["INLINE ; FileName = a.txt ", "a.txt"],
    ["attachment;filename=a.txt;x=y", "a.txt"],
    ['attachment; filename="a b.txt"', "a b.txt"],
    ['attachment; filename="a\\"b\\\\c.txt"', 'a"b\\c.txt'],
    ['attachment; filename="a;b; filename=c.txt"; size=1', "a;b; filename=c.txt"],
    ['attachment; x="; filename=evil; filename*=UTF-8\'\'evil"; filename="a"', "a"],
    ['attachment; x="\\"; filename=evil"', undefined],
    ['attachment; x="; filename=evil', undefined],
    ['attachment; filename=""', undefined],
    ["attachment; flag; ; filename=a", "a"],
    ["attachment; myfilename=a", undefined],
    ["attachment; filename*=UTF-8''%E2%82%AC%20a.txt; filename=b", "€ a.txt"],
    ["attachment; filename=b; FILENAME*=utf-8'en'%e2%82%ac", "€"],
    ["attachment; filename*=UTF-8''it's; filename=b", "it's"],
    ["attachment; filename*=UTF-8''%E2%82; filename=b", "b"],
    ["attachment; filename*=UTF-8''100%; filename=b", "b"],
    ["attachment; filename*=ISO-8859-1''%E9; filename=b", "b"],
    ["attachment; filename*=x; filename=b", "b"],
    ["attachment; filename*=UTF-8''%zz", undefined],
    ['attachment; filename="100%25.txt"', "100%25.txt"],
  ])("%s", (header, filename) => {
    expect(parseDisposition(header)).toEqual(filename === null ? undefined : { filename });
  });
});
