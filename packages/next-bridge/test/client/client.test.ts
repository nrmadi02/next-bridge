import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeError, createClient, isTemporaryError } from "../../src/client";
import { fixture, json, manifestOf, rejection, TestServer } from "./helpers";

const server = new TestServer();
beforeAll(() => server.start());
afterAll(() => server.stop());
beforeEach(() => {
  server.reset();
  // The page's address. The browser client resolves its relative URLs against it.
  vi.stubGlobal("location", new URL(`${server.url}/some/page?x=1`));
});
afterEach(() => vi.unstubAllGlobals());

const api: any = createClient(fixture("get-by-id.ts"));
const orders: any = createClient(fixture("nested-body.ts"));
const get = (...args: unknown[]) => api.post.getById(...(args.length ? args : ["1"]));

describe("calls", () => {
  it("returns the JSON result", async () => {
    server.handle = (response) => json(response, 200, { title: "Hi" });
    expect(await api.post.getById("1")).toEqual({ title: "Hi" });
    expect(await api.post.getById.safe({ id: "1" })).toEqual({ ok: true, data: { title: "Hi" } });
    expect(server.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET /api/post/1",
      "GET /api/post/1",
    ]);
    expect(server.last.headers["content-type"]).toBeUndefined();
  });

  it("sends a JSON body", async () => {
    await orders.orders.create({ body: { note: "é" } }, { headers: { "x-a": "1" } });
    expect(server.last).toMatchObject({ method: "POST", url: "/api/orders", body: '{"note":"é"}' });
    expect(server.last.headers).toMatchObject({ "content-type": "application/json", "x-a": "1" });
  });

  it("sends neither a body nor a content type if `body` is undefined", async () => {
    await orders.orders.create();
    expect(server.last.body).toBe("");
    expect(server.last.headers["content-type"]).toBeUndefined();
  });

  it("returns status and headers from withMeta", async () => {
    server.handle = (response) => json(response, 201, [1], { "x-total": "9" });
    const result = await api.post.getById.withMeta("1");
    expect(result).toMatchObject({ data: [1], status: 201 });
    expect(result.headers.get("x-total")).toBe("9");
  });

  it("returns undefined for 204, and null for a null result", async () => {
    server.handle = (response) => response.writeHead(204).end();
    expect(await get()).toBeUndefined();
    expect(await api.post.getById.safe("1")).toEqual({ ok: true, data: undefined });
    server.handle = (response) => json(response, 200, null);
    expect(await get()).toBeNull();
  });

  it("explains itself outside a browser", async () => {
    vi.stubGlobal("location", undefined);
    expect((await rejection(get())).message).toMatch(/createServerClient/);
    expect(api.post.getById.url("1")).toBe("/api/post/1");
  });
});

describe("shape", () => {
  it("is not thenable, and unknown names are undefined", async () => {
    for (const value of [api, api.post, api.post.getById]) expect(value.then).toBeUndefined();
    // Exists only in the types.
    expect("__types" in api.post.getById).toBe(false);
    expect(await api).toBe(api);
    expect(api.nope).toBeUndefined();
    expect(api.post.nope).toBeUndefined();
    expect(api.constructor).toBeUndefined();
    expect(server.requests).toEqual([]);
  });

  it("supports operations at the root and nested below another namespace", async () => {
    const client: any = createClient(
      manifestOf({
        ping: {},
        "post.list": { segments: ["api", "post"] },
        "post.comments.list": { segments: ["api", "post", "comments"] },
      }),
    );
    await client.ping();
    await client.post.list();
    await client.post.comments.list();
    expect(server.requests.map((r) => r.url)).toEqual(["/api", "/api/post", "/api/post/comments"]);
  });

  it("gives relative URLs for GET only", () => {
    const files: any = createClient(fixture("catch-all.ts"));
    expect(files.files.read.url({ path: ["a b"] })).toBe("/docs/api/files/a%20b/");
    expect(() => orders.orders.create.url()).toThrow(/needs a GET operation/);
  });
});

describe("error responses", () => {
  it("become a BridgeError", async () => {
    server.handle = (response) =>
      json(response, 409, { code: "INSUFFICIENT_STOCK", message: "Sold out", data: { available: 2 } });
    const error = await rejection(get());
    expect(error).toBeInstanceOf(BridgeError);
    expect(error).toMatchObject({
      name: "BridgeError",
      code: "INSUFFICIENT_STOCK",
      message: "Sold out",
      status: 409,
      data: { available: 2 },
    });
    const result = await api.post.getById.safe("1");
    expect(result).toMatchObject({ ok: false, error: { code: "INSUFFICIENT_STOCK" } });
    expect(api.post.getById.isError(error, "INSUFFICIENT_STOCK")).toBe(true);
    expect(api.post.getById.isError(error, "LOCKED")).toBe(false);
    expect(api.post.getById.isError({ code: "LOCKED" }, "LOCKED")).toBe(false);
  });

  it("have undefined data if the server sent none", async () => {
    server.handle = (response) => json(response, 418, { code: "SOMETHING_NEW", message: "?" });
    expect(await rejection(get())).toMatchObject({ code: "SOMETHING_NEW", data: undefined });
  });

  it("keep validation issues", async () => {
    const data = { issues: [{ path: "body.items.0.name", message: "required" }] };
    server.handle = (r) => json(r, 400, { code: "VALIDATION_ERROR", message: "Invalid", data });
    expect(await rejection(get())).toMatchObject({ code: "VALIDATION_ERROR", status: 400, data });
  });

  it.each([
    ["HTML", 200, "<!DOCTYPE html><p>Login</p>"],
    ["an HTML error page", 502, "<h1>Bad gateway</h1>"],
    ["an empty body", 200, ""],
    ["an empty error", 405, ""],
    ["broken JSON", 200, '{"title":"H'],
    ["an unknown error format", 500, '{"error":"boom"}'],
    ["a null error", 500, "null"],
    ["a validation error without issues", 400, '{"code":"VALIDATION_ERROR","message":"x"}'],
  ])("reports %s as INVALID_RESPONSE", async (_name, status, body) => {
    server.handle = (response) => response.writeHead(status).end(body);
    const error = await rejection(get());
    expect(error).toMatchObject({ code: "INVALID_RESPONSE", status, data: { body } });
    expect(error.message).toContain(`status ${status}`);
  });

  it("keeps only the beginning of an invalid body", async () => {
    server.handle = (response) => response.writeHead(500).end("x".repeat(5000));
    expect((await rejection(get())).data.body).toHaveLength(200);
  });
});

describe("isError without a code", () => {
  const client: any = createClient(manifestOf({ "a.one": {}, "a.two": {}, "a.watch": { kind: "stream" }, "a.file": { kind: "file" } }));

  it("accepts only the errors of the same operation", async () => {
    server.handle = (response) => json(response, 409, { code: "LOCKED", message: "x" });
    const error = await rejection(client.a.one());
    expect(error.operation).toBe("a.one");
    expect(client.a.one.isError(error)).toBe(true);
    for (const other of [client.a.two, client.a.watch, client.a.file]) {
      expect(other.isError(error)).toBe(false);
      // With a code, only the code counts.
      expect(other.isError(error, "LOCKED")).toBe(true);
    }
    const { error: result } = await client.a.two.safe();
    expect(client.a.two.isError(result)).toBe(true);
  });

  it("rejects everything else", () => {
    const own = new BridgeError("LOCKED", "x", { status: 409, data: undefined });
    expect(own.operation).toBeUndefined();
    for (const value of [own, new Error("x"), { operation: "a.one", code: "LOCKED" }, null, undefined, "a.one"]) {
      expect(client.a.one.isError(value)).toBe(false);
    }
  });

  it("does not treat a missing code as no code", () => {
    const error = new BridgeError("LOCKED", "x", { status: 409, data: undefined, operation: "a.one" });
    expect(client.a.one.isError(error)).toBe(true);
    expect(client.a.one.isError(error, undefined)).toBe(false);
  });

  it.each([
    ["an invalid response", (r: any) => r.writeHead(200).end("<p>")],
    ["a lost connection", (r: any) => r.destroy()],
    ["a redirect", (r: any) => r.writeHead(304).end()],
    ["an unknown error format", (r: any) => json(r, 500, { error: "boom" })],
    ["an empty body", (r: any) => r.writeHead(200).end()],
  ])("knows the operation of %s", async (_name, handle) => {
    server.handle = handle;
    expect((await rejection(client.a.one())).operation).toBe("a.one");
    expect((await rejection(client.a.file())).operation).toBe("a.file");
    expect((await rejection(client.a.watch.stream()[Symbol.asyncIterator]().next())).operation).toBe("a.watch");
  });
});

describe("isTemporaryError", () => {
  it.each([
    ["NETWORK_ERROR", undefined, true],
    ["NETWORK_ERROR", 200, true], // the connection broke in the body
    ["INTERNAL_SERVER_ERROR", 500, true],
    ["INVALID_RESPONSE", 502, true],
    ["MAINTENANCE", 503, true],
    ["INVALID_RESPONSE", 200, false],
    ["INVALID_RESPONSE", 404, false],
    ["STREAM_TRUNCATED", 200, false],
    ["VALIDATION_ERROR", undefined, false],
    ["VALIDATION_ERROR", 400, false],
    ["UNAUTHORIZED", 401, false],
    ["TOO_MANY_REQUESTS", 429, false],
    ["LOCKED", 499, false],
  ])("%s with status %s: %s", (code, status, expected) => {
    expect(isTemporaryError(new BridgeError(code, "x", { status, data: undefined }))).toBe(expected);
  });

  it("is false for anything but a BridgeError", () => {
    const aborted = new DOMException("x", "AbortError");
    for (const value of [new TypeError("x"), aborted, { code: "NETWORK_ERROR", status: 500 }, null, undefined]) {
      expect(isTemporaryError(value)).toBe(false);
    }
  });
});

describe("network errors", () => {
  it("wraps a refused connection", async () => {
    const other = new TestServer();
    await other.start();
    vi.stubGlobal("location", new URL(other.url));
    other.stop();
    const error = await rejection(get());
    expect(error).toMatchObject({ code: "NETWORK_ERROR", status: undefined, data: undefined });
    expect(error.cause).toBeInstanceOf(TypeError);
  });

  it("wraps a connection that breaks before or during the body", async () => {
    server.handle = (response) => response.destroy();
    expect(await rejection(get())).toMatchObject({ code: "NETWORK_ERROR", status: undefined });

    server.handle = (response) => {
      response.writeHead(200, { "content-length": "100" });
      response.write('{"a":', () => response.destroy());
    };
    const result = await api.post.getById.safe("1");
    expect(result).toMatchObject({ ok: false, error: { code: "NETWORK_ERROR", status: 200 } });
    expect(result.error.cause).toBeInstanceOf(Error);
  });
});

describe("cancellation", () => {
  it.each(["call", "safe", "withMeta"])("throws the original AbortError from %s", async (member) => {
    const call = member === "call" ? api.post.getById : api.post.getById[member];
    const controller = new AbortController();
    server.handle = () => controller.abort();
    const error = await rejection(call("1", { signal: controller.signal }));
    expect(error).toBe(controller.signal.reason);
    expect(error.name).toBe("AbortError");
  });

  it("works while the body is read", async () => {
    const controller = new AbortController();
    server.handle = (response) => {
      response.writeHead(200);
      response.write('{"a":');
      setTimeout(() => controller.abort(), 30);
    };
    const error = await rejection(api.post.getById.safe("1", { signal: controller.signal }));
    expect(error).toBe(controller.signal.reason);
  });

  it("sends nothing if the signal is already aborted", async () => {
    const error = await rejection(api.post.getById.safe("1", { signal: AbortSignal.abort() }));
    expect(error.name).toBe("AbortError");
    expect(server.requests).toEqual([]);
  });

  it("keeps a custom reason", async () => {
    const reason = new Error("page closed");
    const signal = AbortSignal.abort(reason);
    expect(await rejection(api.post.getById("1", { signal }))).toBe(reason);
  });
});

it("safe() does not hide wrong usage", async () => {
  expect(await rejection(api.post.getById.safe(".."))).toBeInstanceOf(TypeError);
  expect(await rejection(api.post.getById.safe("1", { headers: { "a b": "" } }))).toBeInstanceOf(
    TypeError,
  );
});

it("does not import server-only modules", () => {
  const imported = new Set<string>();
  const visit = (url: URL) => {
    const source = readFileSync(url, "utf8");
    for (const [, specifier = ""] of source.matchAll(/^(?:import|export) (?!type ).*from "(.+)"/gm)) {
      if (imported.has(specifier)) continue;
      imported.add(specifier);
      if (specifier.startsWith(".")) visit(new URL(`${specifier}.ts`, url));
    }
  };
  visit(new URL("../../src/client/index.ts", import.meta.url));
  expect([...imported].sort()).toEqual([
    "../schema",
    "./adapters",
    "./check",
    "./client",
    "./errors",
    "./file",
    "./request",
    "./response",
    "./stream",
    "./validate",
  ]);
});
