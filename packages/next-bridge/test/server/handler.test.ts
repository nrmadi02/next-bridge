import * as v from "valibot";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { defineHandler } from "../../src/server/index";
import { call, json } from "./call";

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function errorOf(response: Response) {
  const body = await response.json();
  return { status: response.status, code: body.code };
}
async function pathsOf(response: Response) {
  const body = await response.json();
  expect(body.code).toBe("VALIDATION_ERROR");
  expect(response.status).toBe(400);
  for (const issue of body.data.issues) expect(issue.message).toEqual(expect.any(String));
  return body.data.issues.map((issue: { path: string }) => issue.path);
}

// ---------------------------------------------------------------------------
// The same behavior with both schema libraries
// ---------------------------------------------------------------------------

const zodHandler = defineHandler({
  params: z.object({ id: z.string().min(2) }),
  query: z.object({
    page: z.string().regex(/^\d+$/).transform(Number).optional(),
    tags: z.array(z.string().min(2)),
    ids: z.array(z.string()).optional(),
  }),
  body: z.object({ title: z.string().min(3), items: z.array(z.object({ name: z.string() })) }),
  arrays: ["tags", "ids"],
  handler: async function update({ params, query, body }) {
    return { params, query, body };
  },
});
const valibotHandler = defineHandler({
  params: v.object({ id: v.pipe(v.string(), v.minLength(2)) }),
  query: v.object({
    page: v.optional(v.pipe(v.string(), v.regex(/^\d+$/), v.transform(Number))),
    tags: v.array(v.pipe(v.string(), v.minLength(2))),
    ids: v.optional(v.array(v.string())),
  }),
  body: v.object({ title: v.pipe(v.string(), v.minLength(3)), items: v.array(v.object({ name: v.string() })) }),
  arrays: ["tags", "ids"],
  handler: async function update({ params, query, body }) {
    return { params, query, body };
  },
});

describe.each([
  ["Zod", zodHandler],
  ["Valibot", valibotHandler],
])("%s", (_name, handler) => {
  const valid = { title: "Hello", items: [{ name: "a" }] };

  test("passes schema outputs to the handler", async () => {
    const response = await call(handler, {
      ...json({ ...valid, unknown: 1 }),
      url: "/api/x?page=2&tags=ab&other=1",
      params: { id: "u1" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ params: { id: "u1" }, query: { page: 2, tags: ["ab"] }, body: valid });
  });

  test("reports params, query, and body at once, with the paths of the contract", async () => {
    const response = await call(handler, {
      ...json({ title: "x", items: [{ name: "a" }, {}] }),
      url: "/api/x?page=x&tags=ab&tags=c",
      params: { id: "u" },
    });
    expect((await pathsOf(response)).sort()).toEqual(["body.items.1.name", "body.title", "id", "page", "tags.1"]);
  });

  test("a missing array is [] if the schema requires it, and stays missing otherwise", async () => {
    const response = await call(handler, { ...json(valid), params: { id: "u1" } });
    expect((await response.json()).query).toEqual({ tags: [] });
  });

  test("other query issues remain after a missing array was filled in", async () => {
    const response = await call(handler, { ...json(valid), url: "/api/x?page=x", params: { id: "u1" } });
    expect(await pathsOf(response)).toEqual(["page"]);
  });

  test("null and a wrong type as the body have the path body", async () => {
    for (const body of ["null", "[]", '"text"', "1"]) {
      const response = await call(handler, { ...json(body), params: { id: "u1" } });
      const paths = await pathsOf(response);
      // Valibot accepts an array as an object and then misses its keys.
      if (body !== "[]") expect(paths).toEqual(["body"]);
    }
  });
});

test("an array rule applies to a missing array that was filled in", async () => {
  const handler = defineHandler({
    query: z.object({ tags: z.array(z.string()).min(1) }),
    arrays: ["tags"],
    handler: async function list() {},
  });
  expect(await pathsOf(await call(handler))).toEqual(["tags"]);
});

test("the default of a missing array is used", async () => {
  const handler = defineHandler({
    query: z.object({ tags: z.array(z.string()).default(["all"]) }),
    arrays: ["tags"],
    handler: async function list({ query }) {
      return query.tags;
    },
  });
  expect(await (await call(handler)).json()).toEqual(["all"]);
});

test("query values are decoded, a repeated scalar uses the first value, and odd names are harmless", async () => {
  const handler = defineHandler({
    query: z.looseObject({ q: z.string() }),
    handler: async function list({ query }) {
      return { q: query.q, own: Object.keys(query).sort(), polluted: ({} as Record<string, unknown>).x };
    },
  });
  const response = await call(handler, { url: "/api/x?q=a%20b%26+c&q=second&empty=&__proto__=1" });
  expect(await response.json()).toMatchObject({ q: "a b& c", own: expect.arrayContaining(["empty", "q"]) });
});

test("at most 1000 issues are sent", async () => {
  const handler = defineHandler({ body: z.array(z.string()), handler: async function create() {} });
  expect(await pathsOf(await call(handler, json(Array(5000).fill(1))))).toHaveLength(1000);
});

test("an async schema works", async () => {
  const handler = defineHandler({
    body: z.object({ name: z.string().refine(async (name) => name !== "taken") }),
    handler: async function create({ body }) {
      return body.name;
    },
  });
  expect(await (await call(handler, json({ name: "free" }))).json()).toBe("free");
  expect(await pathsOf(await call(handler, json({ name: "taken" })))).toEqual(["body.name"]);
});

test("catch-all params arrive as they were decoded by Next.js, without decoding again", async () => {
  const handler = defineHandler({
    params: z.object({ path: z.array(z.string()) }),
    handler: async function read({ params }) {
      return params.path;
    },
  });
  // The wire values are a%2Fb%20c and %252F.
  const response = await call(handler, { params: { path: ["a/b c", "%2F"] } });
  expect(await response.json()).toEqual(["a/b c", "%2F"]);
});

test("a schema that throws becomes INTERNAL_SERVER_ERROR", async () => {
  const handler = defineHandler({
    query: z.object({}).transform(() => {
      throw new Error("boom");
    }),
    handler: async function list() {},
  });
  expect(await errorOf(await call(handler))).toEqual({ status: 500, code: "INTERNAL_SERVER_ERROR" });
});

// ---------------------------------------------------------------------------
// Body
// ---------------------------------------------------------------------------

const required = defineHandler({
  query: z.object({ page: z.string() }),
  body: z.object({ title: z.string() }),
  handler: async function create({ body }) {
    return body;
  },
});
const url = "/api/x?page=1";

describe("body", () => {
  test.each([
    ["truncated", '{"title": "a"'],
    ["two values", '{"title":"a"} {}'],
    ["only whitespace", " "],
    ["a byte order mark", '\uFEFF{"title":"a"}'],
    ["single quotes", "{'title':'a'}"],
    ["trailing comma", '{"title":"a",}'],
  ])("%s is BAD_REQUEST", async (_name, body) => {
    expect(await errorOf(await call(required, { ...json(body), url }))).toEqual({ status: 400, code: "BAD_REQUEST" });
  });

  test("the last duplicate key wins", async () => {
    const response = await call(required, { ...json('{"title":"a","title":"b"}'), url });
    expect(await response.json()).toEqual({ title: "b" });
  });

  test("invalid UTF-8 is replaced", async () => {
    const body = Buffer.concat([Buffer.from('{"title":"a'), Buffer.from([0xff]), Buffer.from('"}')]);
    const response = await call(required, { ...json(""), body, url });
    expect(await response.json()).toEqual({ title: "a\uFFFD" });
  });

  test.each(["application/json", "application/json; charset=utf-8", "Application/JSON", " application/json ;x=1"])(
    "content type %j is accepted",
    async (type) => {
      const response = await call(required, { method: "POST", headers: { "content-type": type }, body: '{"title":"a"}', url });
      expect(response.status).toBe(200);
    },
  );

  test.each(["text/plain", "application/jsonp", "application/problem+json", "application/x-www-form-urlencoded", ""])(
    "content type %j is UNSUPPORTED_MEDIA_TYPE",
    async (type) => {
      const response = await call(required, { method: "POST", headers: { "content-type": type }, body: '{"title":"a"}', url });
      expect(await errorOf(response)).toEqual({ status: 415, code: "UNSUPPORTED_MEDIA_TYPE" });
    },
  );

  test("no content type is UNSUPPORTED_MEDIA_TYPE", async () => {
    const response = await call(required, { method: "POST", body: Buffer.from('{"title":"a"}'), url });
    expect(await errorOf(response)).toEqual({ status: 415, code: "UNSUPPORTED_MEDIA_TYPE" });
  });

  test("no body is a missing field, whatever the content type", async () => {
    const attempts = [{ method: "POST" }, json(""), { method: "POST", headers: { "content-type": "text/plain" }, body: "" }];
    for (const init of attempts) expect(await pathsOf(await call(required, { ...init, url }))).toEqual(["body"]);
  });

  test("an optional body may be left out", async () => {
    const handler = defineHandler({
      body: z.object({ title: z.string() }).optional(),
      handler: async function create({ body }) {
        return { body: body ?? null };
      },
    });
    expect(await (await call(handler, { method: "POST" })).json()).toEqual({ body: null });
    expect(await (await call(handler, json(""))).json()).toEqual({ body: null });
    expect(await (await call(handler, json({ title: "a" }))).json()).toEqual({ body: { title: "a" } });
  });

  test("a body that fails while it is read is BAD_REQUEST", async () => {
    const body = new ReadableStream({
      pull() {
        throw new Error("connection lost");
      },
    });
    const response = await call(required, { ...json(""), body, duplex: "half", url });
    expect(await errorOf(response)).toEqual({ status: 400, code: "BAD_REQUEST" });
  });

  test("an unused body is not looked at", async () => {
    const handler = defineHandler({ handler: async function ping({ request }) { return request.text(); } });
    const response = await call(handler, { method: "POST", headers: { "content-type": "text/plain" }, body: "raw" });
    expect(await response.json()).toBe("raw");
  });
});

describe("body size", () => {
  const MB = 1024 * 1024;
  const sized = (size: number) => JSON.stringify({ title: "a".repeat(size - '{"title":""}'.length) });
  /** Without Content-Length. Counts the chunks that were read. */
  function chunked(total: number) {
    const state = { read: 0, cancelled: false };
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (state.read * chunk.length >= total) return controller.close();
        state.read++;
        controller.enqueue(chunk);
      },
      cancel() {
        state.cancelled = true;
      },
    });
    return { state, init: { method: "POST", headers: { "content-type": "application/json" }, body, duplex: "half" as const } };
  }

  test("1 MB is accepted and one byte more is not", async () => {
    expect((await call(required, { ...json(sized(MB)), url })).status).toBe(200);
    expect(await errorOf(await call(required, { ...json(sized(MB + 1)), url }))).toEqual({
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
    });
  });

  test("the limit holds without Content-Length, and reading stops there", async () => {
    const { state, init } = chunked(100 * MB);
    expect(await errorOf(await call(required, { ...init, url }))).toEqual({ status: 413, code: "PAYLOAD_TOO_LARGE" });
    expect(state.read).toBeLessThan(20);
    expect(state.cancelled).toBe(true);
  });

  test("Content-Length alone is enough to reject, without reading", async () => {
    const { state, init } = chunked(MB);
    const headers = { ...init.headers, "content-length": String(MB + 1) };
    expect(await errorOf(await call(required, { ...init, headers, url }))).toEqual({ status: 413, code: "PAYLOAD_TOO_LARGE" });
    expect(state.read).toBeLessThan(2);
  });

  test("the connection is not reused, because the rest of the body is still on it", async () => {
    const response = await call(required, { ...json(sized(MB + 1)), url });
    expect(response.headers.get("connection")).toBe("close");
  });

  test("size is checked before content type, also without Content-Length", async () => {
    const { init } = chunked(2 * MB);
    const response = await call(required, { ...init, headers: { "content-type": "text/plain" }, url });
    expect(await errorOf(response)).toEqual({ status: 413, code: "PAYLOAD_TOO_LARGE" });
  });

  test("a false Content-Length does not help", async () => {
    const { init } = chunked(2 * MB);
    const headers = { ...init.headers, "content-length": "5" };
    expect((await call(required, { ...init, headers, url })).status).toBe(413);
  });

  test("maxBodySize changes the limit", async () => {
    const handler = defineHandler({
      body: z.object({ title: z.string() }),
      maxBodySize: 20,
      handler: async function create() {},
    });
    expect((await call(handler, json(sized(20)))).status).toBe(204);
    expect((await call(handler, json(sized(21)))).status).toBe(413);
  });
});

// ---------------------------------------------------------------------------
// Origin
// ---------------------------------------------------------------------------

describe("origin", () => {
  const handler = defineHandler({
    trustedOrigins: ["https://admin.test", "http://localhost:3000"],
    handler: async function write() {},
  });
  const status = async (headers: Record<string, string>, method = "POST") => (await call(handler, { method, headers })).status;

  // The cases of TestCrossOriginProtectionSecFetchSite and ...Origin in Go's net/http/csrf_test.go.
  test.each([
    ["same-origin", { "sec-fetch-site": "same-origin" }, 204],
    ["none", { "sec-fetch-site": "none" }, 204],
    ["cross-site", { "sec-fetch-site": "cross-site" }, 403],
    ["same-site", { "sec-fetch-site": "same-site" }, 403],
    ["unknown Sec-Fetch-Site", { "sec-fetch-site": "other" }, 403],
    ["neither header", {}, 204],
    ["empty headers", { "sec-fetch-site": "", origin: "" }, 204],
    ["matching origin", { origin: "https://app.test" }, 204],
    ["other scheme", { origin: "http://app.test" }, 204],
    ["other origin", { origin: "https://evil.test" }, 403],
    ["other port", { origin: "https://app.test:8443" }, 403],
    ["default port written out", { origin: "https://app.test:443" }, 403],
    ["null origin", { origin: "null" }, 403],
    ["host as a prefix", { origin: "https://app.test.evil.test" }, 403],
    ["host as user info", { origin: "https://app.test@evil.test" }, 403],
    ["Sec-Fetch-Site wins over a matching origin", { "sec-fetch-site": "cross-site", origin: "https://app.test" }, 403],
    ["Sec-Fetch-Site wins over another origin", { "sec-fetch-site": "same-origin", origin: "https://evil.test" }, 204],
    ["trusted", { origin: "https://admin.test" }, 204],
    ["trusted with Sec-Fetch-Site", { origin: "https://admin.test", "sec-fetch-site": "cross-site" }, 204],
    ["trusted with a port", { origin: "http://localhost:3000", "sec-fetch-site": "same-site" }, 204],
    ["trusted host, other scheme", { origin: "http://admin.test" }, 403],
  ])("%s", async (_name, headers, expected) => {
    expect(await status(headers as Record<string, string>)).toBe(expected);
  });

  test("the host includes the port", async () => {
    expect(await status({ host: "app.test:3000", origin: "http://app.test:3000" })).toBe(204);
    expect(await status({ host: "app.test:3000", origin: "http://app.test" })).toBe(403);
  });

  test("applies to every method that writes", async () => {
    const headers = { "sec-fetch-site": "cross-site" };
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect(await status(headers, method)).toBe(403);
    expect(await status(headers, "GET")).toBe(204);
  });

  test("has its own code", async () => {
    const response = await call(handler, { method: "POST", headers: { "sec-fetch-site": "cross-site" } });
    expect(await errorOf(response)).toEqual({ status: 403, code: "CROSS_ORIGIN_REQUEST" });
  });

  test.each(["admin.test", "https://", "https://admin.test/", "https://admin.test?x", "https://admin.test#x", ""])(
    "the trusted origin %j is a mistake",
    (origin) => {
      expect(() => defineHandler({ trustedOrigins: [origin], handler: async function write() {} })).toThrow(TypeError);
    },
  );
});

// ---------------------------------------------------------------------------
// Order
// ---------------------------------------------------------------------------

test("checks run in the order origin, size, content type, parsing, validation, handler", async () => {
  const run = vi.fn();
  const handler = defineHandler({
    params: z.object({ id: z.string().min(2) }),
    body: z.object({ title: z.string() }),
    maxBodySize: 20,
    handler: async function create() {
      run();
    },
  });
  const init = {
    method: "POST",
    headers: { "sec-fetch-site": "cross-site", "content-type": "text/plain" } as Record<string, string>,
    body: "x".repeat(21),
    params: { id: "u" },
  };
  const code = async () => (await errorOf(await call(handler, { ...init, headers: { "content-length": String(init.body.length), ...init.headers } }))).code;

  expect(await code()).toBe("CROSS_ORIGIN_REQUEST");
  delete init.headers["sec-fetch-site"];
  expect(await code()).toBe("PAYLOAD_TOO_LARGE");
  init.body = "x";
  expect(await code()).toBe("UNSUPPORTED_MEDIA_TYPE");
  init.headers["content-type"] = "application/json";
  expect(await code()).toBe("BAD_REQUEST");
  init.body = "{}";
  expect(await code()).toBe("VALIDATION_ERROR");
  expect(run).not.toHaveBeenCalled();
  init.body = '{"title":"a"}';
  init.params.id = "u1";
  expect((await call(handler, init)).status).toBe(204);
  expect(run).toHaveBeenCalledOnce();
});

// ---------------------------------------------------------------------------
// Response
// ---------------------------------------------------------------------------

describe("response", () => {
  test("JSON", async () => {
    const at = new Date(0);
    const handler = defineHandler({
      handler: async function read() {
        return { at, gone: undefined, list: [undefined] };
      },
    });
    const response = await call(handler);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.text()).toBe('{"at":"1970-01-01T00:00:00.000Z","list":[null]}');
  });

  test("falsy results are not empty", async () => {
    for (const value of [null, 0, "", false]) {
      const response = await call(defineHandler({ handler: async function read() { return value; } }));
      expect(response.status).toBe(200);
      expect(await response.json()).toBe(value);
    }
  });

  test("undefined is 204 without body or content type", async () => {
    const response = await call(defineHandler({ handler: function sync() {} }));
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
    expect(response.headers.has("content-type")).toBe(false);
  });

  test("status, headers, and cookies", async () => {
    const handler = defineHandler({
      handler: async function create({ request, res }) {
        res.status(201);
        res.headers.set("x-id", request.headers.get("x-request-id") ?? "");
        res.headers.append("vary", "cookie");
        res.setCookie("session", "a b;c", { httpOnly: true, secure: true, sameSite: "lax", maxAge: 60 });
        res.setCookie("old", "", { path: "/app", domain: "app.test", expires: new Date(0), partitioned: true });
        return { cookie: request.cookies.get("seen")?.value };
      },
    });
    const response = await call(handler, { method: "POST", headers: { "x-request-id": "r1", cookie: "seen=yes" } });
    expect(response.status).toBe(201);
    expect(response.headers.get("x-id")).toBe("r1");
    expect(response.headers.get("vary")).toBe("cookie");
    expect(response.headers.getSetCookie()).toEqual([
      "session=a%20b%3Bc; Path=/; Max-Age=60; Secure; HttpOnly; SameSite=lax",
      "old=; Path=/app; Domain=app.test; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Partitioned",
    ]);
    expect(await response.json()).toEqual({ cookie: "yes" });
  });

  test("204 keeps headers and cookies", async () => {
    const handler = defineHandler({
      handler: async function signOut({ res }) {
        res.setCookie("session", "", { maxAge: 0 });
      },
    });
    const response = await call(handler, { method: "DELETE" });
    expect(response.status).toBe(204);
    expect(response.headers.getSetCookie()).toEqual(["session=; Path=/; Max-Age=0"]);
  });

  test("res does not affect an error", async () => {
    const handler = defineHandler({
      handler: async function fail({ res }) {
        res.status(201);
        res.headers.set("x-id", "1");
        res.setCookie("a", "b");
        throw new Error("boom");
      },
    });
    const response = await call(handler);
    expect(response.status).toBe(500);
    expect(response.headers.has("x-id")).toBe(false);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  test.each([
    ["a bigint", () => 1n],
    ["a function", () => () => {}],
    ["a circular object", () => { const a: Record<string, unknown> = {}; a.a = a; return a as unknown; }],
    ["a Response", () => Response.json({})],
  ])("%s becomes INTERNAL_SERVER_ERROR and is logged", async (_name, value) => {
    const response = await call(defineHandler({ handler: async function read() { return value() as unknown; } }));
    expect(await errorOf(response)).toEqual({ status: 500, code: "INTERNAL_SERVER_ERROR" });
    expect(log).toHaveBeenCalledOnce();
  });

  test("Content-Type and Content-Length cannot be changed", async () => {
    const handler = defineHandler({
      handler: async function read({ res }) {
        res.headers.set("content-type", "text/html");
        res.headers.set("content-length", "1");
        return "<b>";
      },
    });
    const { headers } = await call(handler);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.has("content-length")).toBe(false);
  });

  test("data with status 204 is a mistake", async () => {
    const handler = defineHandler({
      handler: async function read({ res }) {
        res.status(204);
        return { lost: true };
      },
    });
    expect((await call(handler)).status).toBe(500);
  });

  test("invalid status and cookies are rejected", async () => {
    const attempts = [
      (res: any) => res.status(199),
      (res: any) => res.status(302),
      (res: any) => res.status(404),
      (res: any) => res.setCookie("a b", ""),
      (res: any) => res.setCookie("a", "", { path: "/; Domain=evil.test" }),
      (res: any) => res.setCookie("a", "", { domain: "x\r\nset-cookie: b=1" }),
    ];
    for (const attempt of attempts) {
      const response = await call(defineHandler({ handler: async function write({ res }) { attempt(res); } }));
      expect(response.status).toBe(500);
    }
  });
});

test.each([Number.NaN, 0, -1, Number.POSITIVE_INFINITY])("maxBodySize %d is rejected when the module loads", (maxBodySize) => {
  expect(() => defineHandler({ maxBodySize, handler: async function save() {} })).toThrow(/maxBodySize/);
});
