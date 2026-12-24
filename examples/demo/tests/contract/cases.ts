import { expect } from "vitest";
import { generate } from "../../lib/files";
import { checksum, type Cookie, form, formOfSize, type Part, type Request, type StreamEvent } from "./http";

/** What a caller can see of a response. */
export type Expected = {
  status: number;
  /** The whole JSON body, the events of a stream, or the checksum of a file. `undefined` means that there is no body. */
  body?: unknown;
  /** Only the listed headers are compared. `undefined` means that the header must be absent. */
  headers?: Record<string, string | undefined>;
  /** All cookies. Default: none. */
  cookies?: Cookie[];
};

export type Case = {
  name: string;
  /** `path` starts after /api/go or /api/ts. */
  request: Request;
  /** What the design asks for, in both runtimes and both modes. */
  expected: Expected | ((mode: Mode) => Expected);
  /** A known difference: what TypeScript answers instead. Tested too, so it cannot change unnoticed. */
  differs?: { why: string; ts: Expected };
  /** The server may close the connection before the body is sent, see large-bodies.test.ts. */
  mayBreak?: boolean;
};

export type Mode = "dev" | "prod";

const SEEDED = "11111111-1111-4111-8111-111111111111";
const EDITABLE = "22222222-2222-4222-8222-222222222222";
const REMOVABLE = "33333333-3333-4333-8333-333333333333";
const LOCKED = "44444444-4444-4444-8444-444444444444";
const UNKNOWN = "99999999-9999-4999-8999-999999999999";

const seeded = {
  id: SEEDED,
  title: "Hello from both runtimes",
  status: "published",
  tags: ["intro", "shared"],
  note: null,
  version: 1,
  locked: false,
  createdAt: "2026-01-02T03:04:05.678Z",
};
const locked = {
  id: LOCKED,
  title: "Locked by another user",
  status: "published",
  tags: ["shared"],
  note: null,
  version: 7,
  locked: true,
  createdAt: "2026-01-05T03:04:05.678Z",
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const JSON_TYPE = { "content-type": "application/json" };

const get = (path: string, headers?: Record<string, string>): Request => ({ path, headers });
const json = (method: string, path: string, body: unknown, headers?: Record<string, string>): Request => ({
  method,
  path,
  headers: { ...JSON_TYPE, ...headers },
  body: typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body),
});

const ok = (body: unknown, status = 200): Expected => ({
  status,
  body,
  headers: { "content-type": "application/json" },
});
const error = (status: number, code: string, message: unknown = expect.any(String), data?: unknown): Expected => ({
  status,
  body: { code, message, ...(data !== undefined && { data }) },
  headers: { "content-type": "application/json" },
});
/** The order counts: path, query, body, and within them the order of the declaration. */
const invalid = (...paths: string[]): Expected =>
  error(400, "VALIDATION_ERROR", expect.any(String), {
    issues: paths.map((path) => ({ path, message: expect.any(String) })),
  });
const badRequest = error(400, "BAD_REQUEST");
const crossOrigin = error(403, "CROSS_ORIGIN_REQUEST");
const tooLarge = error(413, "PAYLOAD_TOO_LARGE");
const wrongType = error(415, "UNSUPPORTED_MEDIA_TYPE");
/** Details only in development. */
const internal = (mode: Mode): Expected =>
  error(500, "INTERNAL_SERVER_ERROR", mode === "dev" ? expect.stringContaining("secret detail") : "Internal server error");

const stream = (events: StreamEvent[], status = 200): Expected => ({
  status,
  body: events,
  headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" },
});
const played = (count: number): StreamEvent[] =>
  Array.from({ length: count }, (_, index) => ["data", { index, text: '<b> & "✓😀"\r\n\ndata: x\u2028', note: null }]);
/** The same error twice: instead of the first chunk, and after two chunks. */
const failsBothWays = (kind: string, expected: Expected | ((mode: Mode) => Expected)): Case[] => {
  const inMode = (mode: Mode) => (typeof expected === "function" ? expected(mode) : expected);
  return [
    { name: `${kind}, before the first chunk`, request: get(`/lab/events/${kind}`), expected },
    {
      name: `${kind}, after two chunks`,
      request: get(`/lab/events/${kind}?after=2`),
      expected: (mode) => stream([...played(2), ["error", inMode(mode).body]]),
    },
  ];
};

const echo = { text: "hello", count: 1, items: [] };
const echoed = { text: "hello", count: 1, ratio: null, flag: false, items: [], labels: {}, extra: null };

/** `{"text":"aaa"}` with exactly `size` bytes. */
const limited = (size: number) => JSON.stringify({ text: "a".repeat(size - 11) });
const MEGABYTE = 1024 * 1024;
const padded = (size: number) => JSON.stringify(echo).padEnd(size, " ");

const post = (body: unknown, headers?: Record<string, string>) => json("POST", "/lab/echo", body, headers);
const limit = (body: string, headers?: Record<string, string>) => json("POST", "/lab/limit", body, headers);
const small = (headers: Record<string, string>) => limit(limited(20), headers);
const accepted = ok({ text: "a".repeat(9) });

/** Has every byte, and text that looks like the end of a part. */
const BINARY = Buffer.concat([Buffer.from(generate(1000)), Buffer.from("\r\n--\r\n----demo\r\n\0"), Buffer.from([0xff, 0xfe])]);
const LARGE = Buffer.from(generate(1_500_000));

const title: Part = { name: "title", value: "t" };
const upload = (name: string, filename: string, value: string | Buffer = "content", type = "text/plain"): Part => ({ name, filename, value, type });
const info = ({ filename = "", type, value }: Part, name = filename) => ({
  filename: name,
  contentType: type,
  ...checksum(Buffer.from(value)),
});
/** What `/lab/upload` answers, if only the required fields were sent. */
const uploaded = (file: unknown, others = {}) =>
  ok({ title: "t", note: null, count: 0, flag: null, tags: [], file, extra: null, photos: [], ...others });
const sent = (...parts: Part[]) => form("/lab/upload", parts);
/** The whole form has 216 bytes. */
const cut = (length: number) => form("/lab/upload", [title, upload("file", "a.txt")], (body) => body.subarray(0, length));
const cutOff = error(400, "BAD_REQUEST", expect.stringContaining("experimental.proxyClientMaxBodySize"));
/** One file with a name as it is on the wire, and as the handler gets it. */
const named = (what: string, wire: string, filename: string): Case => {
  const file = upload("file", wire);
  return { name: `file name: ${what}`, request: sent(title, file), expected: uploaded(info(file, filename)) };
};
/** What `formOfSize` sends besides the content of the file. The limit counts it as well. */
const FORM_OVERHEAD = 227;
const sized = (path: string, name: string, size: number, expected: Expected): Case[] =>
  [false, true].map((chunked) => ({
    name: chunked ? `${name}, chunked` : name,
    request: formOfSize(path, size, chunked),
    expected,
    mayBreak: expected === tooLarge,
  }));

const open = (kind: string, query: Record<string, string> = {}) => get(`/lab/download/${kind}?${new URLSearchParams(query)}`);
const file = (size: number, headers: Record<string, string | undefined> = {}): Expected => ({
  status: 200,
  body: checksum(generate(size)),
  headers: { "content-type": "application/octet-stream", "content-disposition": "attachment", ...headers },
});
const download = (name: string, query: Record<string, string>, disposition: string): Case => ({
  name,
  request: open("whole", { size: "10", ...query }),
  expected: file(10, { "content-disposition": disposition }),
});

const GUARD = "/lab/guard";
const LOGGED_IN = { cookie: "session=alice" };
const CROSS_SITE = { "sec-fetch-site": "cross-site" };
const unauthorized = error(401, "UNAUTHORIZED", "You are not logged in");
/** What the guard adds to the response. Exactly once, although the handler calls the guard as well. */
const guarded = (expected: Expected): Expected => ({
  ...expected,
  headers: { ...expected.headers, "x-user": "alice" },
  cookies: [{ name: "renewed", value: "alice", path: "/" }],
});
/** The guard has run, but nothing of what it has set is in the response. */
const failedAfterGuard: Expected = {
  ...error(409, "CONFLICT", "conflict"),
  headers: { "content-type": "application/json", "x-user": undefined },
};
/** The same request without a session, and with one. */
const guardedRequest = (name: string, request: Request, expected: Expected): Case[] => [
  { name: `${name}, without a session`, request, expected: unauthorized },
  { name: `${name}, with a session`, request: { ...request, headers: { ...request.headers, ...LOGGED_IN } }, expected },
];
const emptyGuard = (mode: Mode): Expected =>
  error(500, "INTERNAL_SERVER_ERROR", mode === "dev" ? expect.stringMatching(/the guard returned/i) : "Internal server error");

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

export const groups: Record<string, Case[]> = {
  posts: [
    {
      name: "list with a status, a tag, and a limit",
      request: get("/posts?status=published&tags=shared&limit=1"),
      expected: ok({ items: [seeded], total: 2 }),
    },
    {
      name: "list with the filter that matches several posts",
      request: get("/posts?status=published&tags=shared"),
      expected: ok({ items: [seeded, locked], total: 2 }),
    },
    {
      name: "list with repeated tags",
      request: get("/posts?tags=shared&tags=intro"),
      expected: ok({ items: [seeded], total: 1 }),
    },
    { name: "list without a match", request: get("/posts?tags=nope"), expected: ok({ items: [], total: 0 }) },
    {
      name: "list with invalid values",
      request: get("/posts?status=deleted&limit=101"),
      expected: invalid("status", "limit"),
    },
    { name: "getById", request: get(`/posts/${SEEDED}`), expected: ok(seeded) },
    {
      name: "getById of an unknown post",
      request: get(`/posts/${UNKNOWN}`),
      expected: error(404, "NOT_FOUND", `There is no post ${UNKNOWN}`),
    },
    { name: "getById with an invalid ID", request: get("/posts/1"), expected: invalid("id") },
    {
      name: "getById with an uppercase UUID",
      request: get("/posts/AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA"),
      expected: invalid("id"),
    },
    {
      name: "create",
      request: json("POST", "/posts", { title: "Created ✓", status: "draft", tags: ["contract"], note: "" }),
      expected: {
        status: 201,
        body: {
          id: expect.stringMatching(/^[0-9a-f-]{36}$/),
          title: "Created ✓",
          status: "draft",
          tags: ["contract"],
          note: "",
          version: 1,
          locked: false,
          createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/),
        },
        headers: { "content-type": "application/json", "x-post-id": expect.any(String) },
      },
    },
    {
      name: "create with invalid values",
      request: json("POST", "/posts", { title: "x", status: "deleted", tags: ["ok", "", ""], note: "n".repeat(501) }),
      expected: invalid("body.title", "body.status", "body.tags.1", "body.tags.2", "body.note"),
    },
    {
      name: "create without any field",
      request: json("POST", "/posts", {}),
      expected: invalid("body.title", "body.status", "body.tags"),
    },
    {
      name: "update of a locked post",
      request: json("PATCH", `/posts/${LOCKED}`, { title: "Changed", version: 7 }),
      expected: error(423, "POST_LOCKED", "The post is locked"),
    },
    {
      name: "update with an old version",
      request: json("PATCH", `/posts/${EDITABLE}`, { title: "Changed", version: 0 }),
      expected: error(409, "VERSION_CONFLICT", "The post has changed", { current: 1 }),
    },
    {
      name: "update",
      request: json("PATCH", `/posts/${EDITABLE}`, { title: "Changed", version: 1 }),
      expected: ok({
        id: EDITABLE,
        title: "Changed",
        status: "draft",
        tags: ["editable"],
        note: null,
        version: 2,
        locked: false,
        createdAt: "2026-01-03T03:04:05.678Z",
        editedAt: expect.any(String),
      }),
    },
    {
      name: "update with an invalid path and an invalid body",
      request: json("PATCH", "/posts/1", { title: "x", version: 1 }),
      expected: invalid("id", "body.title"),
    },
    {
      name: "remove",
      request: { method: "DELETE", path: `/posts/${REMOVABLE}` },
      expected: { status: 204, headers: { "content-type": undefined } },
    },
    {
      name: "remove again",
      request: { method: "DELETE", path: `/posts/${REMOVABLE}` },
      expected: error(404, "NOT_FOUND", `There is no post ${REMOVABLE}`),
    },
  ],

  paths: [
    { name: "catch-all", request: get("/files/a/b/c"), expected: ok({ path: ["a", "b", "c"] }) },
    { name: "encoded slash", request: get("/files/a%2Fb/c"), expected: ok({ path: ["a/b", "c"] }) },
    { name: "encoded slash at the end", request: get("/files/c/a%2Fb"), expected: ok({ path: ["c", "a/b"] }) },
    {
      name: "space, plus, percent, and unicode",
      request: get("/files/a%20b/c+d/100%25/%E2%9C%93%F0%9F%98%80"),
      expected: ok({ path: ["a b", "c+d", "100%", "✓😀"] }),
    },
    {
      name: "segments that repeat folder names",
      request: get("/files/files/api/files"),
      expected: ok({ path: ["files", "api", "files"] }),
    },
    { name: "empty optional catch-all", request: get("/docs"), expected: ok({ slug: [] }) },
    { name: "optional catch-all", request: get("/docs/a%2Fb/c"), expected: ok({ slug: ["a/b", "c"] }) },
    { name: "single segment", request: get("/lab/errors/a%2Fb%20%C3%A9"), expected: ok({ kind: "a/b é" }) },
  ],

  errors: [
    { name: "BAD_REQUEST", request: get("/lab/errors/bad-request"), expected: error(400, "BAD_REQUEST", "bad request") },
    { name: "UNAUTHORIZED", request: get("/lab/errors/unauthorized"), expected: error(401, "UNAUTHORIZED", "unauthorized") },
    { name: "FORBIDDEN", request: get("/lab/errors/forbidden"), expected: error(403, "FORBIDDEN", "forbidden") },
    { name: "NOT_FOUND", request: get("/lab/errors/not-found"), expected: error(404, "NOT_FOUND", "not found") },
    { name: "CONFLICT", request: get("/lab/errors/conflict"), expected: error(409, "CONFLICT", "conflict") },
    {
      name: "TOO_MANY_REQUESTS",
      request: get("/lab/errors/too-many-requests"),
      expected: error(429, "TOO_MANY_REQUESTS", "too many requests"),
    },
    {
      name: "domain error with data",
      request: get("/lab/errors/domain-with-data"),
      expected: error(409, "OUT_OF_STOCK", "Only 2 left", { available: 2, warehouses: [] }),
    },
    {
      name: "domain error without data",
      request: get("/lab/errors/domain-without-data"),
      expected: error(418, "TEAPOT", "I am a teapot"),
    },
    { name: "domain error that is not registered", request: get("/lab/errors/unregistered"), expected: internal },
    { name: "ordinary error", request: get("/lab/errors/ordinary"), expected: internal },
    { name: "panic in Go, thrown string in TypeScript", request: get("/lab/errors/panic"), expected: internal },
    {
      name: "an error drops the status, headers, and cookies",
      request: get("/lab/errors/after-headers"),
      expected: { ...error(409, "CONFLICT", "conflict"), headers: { "x-demo": undefined } },
    },
  ],

  responses: [
    {
      name: "status, headers, and cookies",
      request: { method: "POST", path: "/lab/reply" },
      expected: {
        status: 202,
        body: { ok: true },
        headers: { "content-type": "application/json", "x-demo": "yes", "cache-control": "private, max-age=5" },
        cookies: [
          {
            name: "first",
            value: "abc123",
            path: "/",
            "max-age": "60",
            httponly: true,
            secure: true,
            samesite: "strict",
          },
          { name: "second", value: "2", path: "/api" },
        ],
      },
    },
    {
      name: "an empty result is always 204",
      request: { method: "DELETE", path: "/lab/reply" },
      expected: { status: 204, headers: { "content-type": undefined, "x-demo": "yes" } },
    },
    {
      name: "nil, null, omitted, and special values",
      request: get("/lab/shapes"),
      expected: ok({
        nilSlice: [],
        nilMap: {},
        nilBytes: "",
        bytes: "aGk/Pg==",
        nullPointer: null,
        pointer: "",
        zeroText: "",
        zeroNumber: 0,
        tree: { name: "root", children: [{ name: "leaf", children: [] }] },
        unicode: "<b>&amp; ✓ é 😀 \u2028 \0",
        large: 1e21,
        small: 0.1,
        quoted: "9007199254740993",
      }),
    },
    {
      name: "NODE_ENV of the handler",
      request: get("/lab/env"),
      expected: (mode) => ok({ nodeEnv: mode === "dev" ? "development" : "production" }),
    },
    {
      name: "login",
      request: json("POST", "/session", { user: "alice" }),
      expected: {
        ...ok({ user: "alice" }),
        cookies: [{ name: "session", value: "alice", path: "/", "max-age": "3600", httponly: true, samesite: "lax" }],
      },
    },
    {
      name: "read a cookie",
      request: get("/session", { cookie: "other=1; session=alice; last=2" }),
      expected: ok({ user: "alice" }),
    },
    {
      name: "missing cookie",
      request: get("/session"),
      expected: error(401, "UNAUTHORIZED", "You are not logged in"),
    },
    {
      name: "logout",
      request: { method: "DELETE", path: "/session" },
      expected: { status: 204, cookies: [{ name: "session", value: "", path: "/", "max-age": "0" }] },
    },
  ],

  bodies: [
    { name: "only the required fields", request: post(echo), expected: ok(echoed) },
    {
      name: "all fields",
      request: post({
        ...echo,
        ratio: -1.5e-7,
        flag: true,
        items: [{ name: "nut", quantity: 3 }],
        labels: { "a.b": "c", "": "empty" },
        extra: { deep: [1, null, "x"] },
      }),
      expected: ok({
        ...echoed,
        ratio: -1.5e-7,
        flag: true,
        items: [{ name: "nut", quantity: 3 }],
        labels: { "a.b": "c", "": "empty" },
        extra: { deep: [1, null, "x"] },
      }),
    },
    { name: "null for a nullable field", request: post({ ...echo, ratio: null, extra: null }), expected: ok(echoed) },
    {
      name: "null for fields that are not nullable",
      request: post({ text: null, count: null, flag: null, items: null, labels: null }),
      expected: invalid("body.text", "body.count", "body.flag", "body.items", "body.labels"),
    },
    {
      name: "zero values count as present",
      request: post({ ...echo, count: 0, flag: false }),
      expected: ok({ ...echoed, count: 0 }),
    },
    { name: "unknown fields are ignored", request: post({ ...echo, nope: { a: 1 } }), expected: ok(echoed) },
    { name: "names are case-sensitive", request: post({ ...echo, text: undefined, Text: "hello" }), expected: invalid("body.text") },
    {
      name: "missing and mistyped fields",
      request: post({ count: "1", items: [{ name: "nut" }, 5, { name: 1, quantity: 1 }], labels: { a: "b", c: 1 } }),
      expected: invalid("body.text", "body.count", "body.items.0.quantity", "body.items.1", "body.items.2.name", "body.labels.c"),
    },
    {
      name: "all broken rules",
      request: post({ text: "hi", count: -1, items: [{ name: "nut", quantity: 1 }, { name: "x", quantity: 0 }] }),
      expected: invalid("body.text", "body.count", "body.items.1.name", "body.items.1.quantity"),
    },
    { name: "fraction for an integer", request: post({ ...echo, count: 1.5 }), expected: invalid("body.count") },
    { name: "integer out of range", request: post({ ...echo, count: 2 ** 31 }), expected: invalid("body.count") },
    { name: "integer as 1.0", request: post('{"text":"hello","count":1.0,"items":[]}'), expected: ok(echoed) },
    { name: "number too large for a float", request: post('{"text":"hello","count":1,"items":[],"ratio":1e999}'), expected: invalid("body.ratio") },
    { name: "the last duplicate key wins", request: post('{"text":1,"count":1,"items":[],"text":"hello"}'), expected: ok(echoed) },
    { name: "length in characters, too short", request: post({ ...echo, text: "😀😀" }), expected: invalid("body.text") },
    { name: "length in characters", request: post({ ...echo, text: "✓é😀".repeat(6) }), expected: ok({ ...echoed, text: "✓é😀".repeat(6) }) },
    {
      name: "invalid UTF-8 is replaced",
      request: post(Buffer.concat([Buffer.from('{"text":"abc'), Buffer.from([0xff]), Buffer.from('","count":1,"items":[]}')])),
      expected: ok({ ...echoed, text: "abc\uFFFD" }),
    },
    {
      name: "half of a surrogate pair",
      request: post('{"text":"abc\\ud800","count":1,"items":[]}'),
      expected: ok({ ...echoed, text: "abc\uFFFD" }),
      differs: {
        why: "A Go string is UTF-8 and cannot hold half of a surrogate pair. A JavaScript string can.",
        ts: ok({ ...echoed, text: "abc\ud800" }),
      },
    },
    {
      name: "wrong structure and broken rule",
      request: post({ text: "hi", count: "1", items: [] }),
      expected: invalid("body.count"),
      differs: {
        why: "Accepted in the design: Go checks rules only if the structure is right, a schema checks both at once.",
        ts: invalid("body.text", "body.count"),
      },
    },
    {
      name: "wrong structure in the body and broken rule in the path",
      request: json("PATCH", "/posts/1", {}),
      expected: invalid("body.title", "body.version"),
      differs: {
        why: "Accepted in the design: Go checks rules only if the structure is right, a schema checks both at once.",
        ts: invalid("id", "body.title", "body.version"),
      },
    },

    { name: "empty body", request: post(""), expected: invalid("body") },
    { name: "no body", request: { method: "POST", path: "/lab/echo" }, expected: invalid("body") },
    { name: "empty body with another content type", request: post("", { "content-type": "text/plain" }), expected: invalid("body") },
    { name: "null as the body", request: post("null"), expected: invalid("body") },
    { name: "array as the body", request: post("[]"), expected: invalid("body") },
    { name: "string as the body", request: post('"text"'), expected: invalid("body") },
    { name: "optional body, not sent", request: { method: "PUT", path: "/lab/echo" }, expected: ok({ text: null }) },
    { name: "optional body, null", request: json("PUT", "/lab/echo", "null"), expected: ok({ text: null }) },
    { name: "optional body", request: json("PUT", "/lab/echo", { text: "x" }), expected: ok({ text: "x" }) },
    { name: "optional body, wrong structure", request: json("PUT", "/lab/echo", {}), expected: invalid("body.text") },

    { name: "broken JSON", request: post('{"text":'), expected: badRequest },
    { name: "text after the JSON", request: post(`${JSON.stringify(echo)} x`), expected: badRequest },
    { name: "only whitespace", request: post("  \n"), expected: badRequest },
    { name: "byte order mark", request: post(`\uFEFF${JSON.stringify(echo)}`), expected: badRequest },
    { name: "whitespace around the JSON", request: post(`\r\n\t ${JSON.stringify(echo)} \n`), expected: ok(echoed) },
    {
      name: "broken JSON and an invalid path",
      request: json("PATCH", "/posts/1", "{"),
      expected: badRequest,
    },

    { name: "content type with a charset", request: post(echo, { "content-type": "Application/JSON ; charset=utf-8" }), expected: ok(echoed) },
    { name: "wrong content type", request: post(echo, { "content-type": "text/plain" }), expected: wrongType },
    { name: "form content type", request: post(echo, { "content-type": "application/x-www-form-urlencoded" }), expected: wrongType },
    { name: "similar content type", request: post(echo, { "content-type": "application/merge-patch+json" }), expected: wrongType },
    { name: "no content type", request: { method: "POST", path: "/lab/echo", body: JSON.stringify(echo) }, expected: wrongType },
    { name: "wrong content type before broken JSON", request: post("{", { "content-type": "text/plain" }), expected: wrongType },

    { name: "time with an offset", request: json("POST", "/lab/time", { at: "2026-01-02T03:04:05.5+07:00" }), expected: ok({ seconds: 1767297845 }) },
    { name: "time in another format", request: json("POST", "/lab/time", { at: "2026-01-02" }), expected: invalid("body.at") },
    {
      name: "time in a response",
      request: get("/lab/time"),
      expected: ok({ withMilliseconds: "2026-01-02T03:04:05.678Z", wholeSecond: "2026-01-02T03:04:05Z" }),
      differs: {
        why: "The same time as text: Go leaves out a fraction of zero, JSON.stringify always writes three digits.",
        ts: ok({ withMilliseconds: "2026-01-02T03:04:05.678Z", wholeSecond: "2026-01-02T03:04:05.000Z" }),
      },
    },
    { name: "rule for the whole body, passed", request: json("POST", "/lab/range", { from: 1, to: 1 }), expected: ok({ from: 1, to: 1 }) },
    {
      name: "rule for the whole body",
      request: json("POST", "/lab/range", { from: 2, to: 1 }),
      expected: invalid(""),
      differs: {
        why: "`Validate` in Go belongs to the whole request, `refine` on a body schema to the body.",
        ts: invalid("body"),
      },
    },
  ],

  limits: [
    { name: "exactly the limit", request: limit(limited(64)), expected: ok({ text: "a".repeat(53) }) },
    { name: "one byte more", request: limit(limited(65)), expected: tooLarge },
    { name: "exactly the limit, chunked", request: { ...limit(limited(64)), chunked: true }, expected: ok({ text: "a".repeat(53) }) },
    { name: "one byte more, chunked", request: { ...limit(limited(65)), chunked: true }, expected: tooLarge },
    { name: "exactly the default of 1 MB", request: post(padded(MEGABYTE)), expected: ok(echoed) },
    { name: "one byte more than 1 MB", request: post(padded(MEGABYTE + 1)), expected: tooLarge, mayBreak: true },
    { name: "one byte more than 1 MB, chunked", request: { ...post(padded(MEGABYTE + 1)), chunked: true }, expected: tooLarge, mayBreak: true },
    { name: "300 KB with a limit of 64 bytes", request: limit(limited(300_000)), expected: tooLarge, mayBreak: true },
    { name: "300 KB with a limit of 64 bytes, chunked", request: { ...limit(limited(300_000)), chunked: true }, expected: tooLarge, mayBreak: true },
    { name: "too large before the content type", request: limit("x".repeat(65), { "content-type": "text/plain" }), expected: tooLarge },
  ],

  origins: [
    { name: "same-origin", request: small({ "sec-fetch-site": "same-origin" }), expected: accepted },
    { name: "none", request: small({ "sec-fetch-site": "none" }), expected: accepted },
    { name: "neither header", request: small({}), expected: accepted },
    { name: "cross-site", request: small({ "sec-fetch-site": "cross-site" }), expected: crossOrigin },
    { name: "same-site is another origin", request: small({ "sec-fetch-site": "same-site" }), expected: crossOrigin },
    { name: "same-origin wins over Origin", request: small({ "sec-fetch-site": "same-origin", origin: "https://evil.example" }), expected: accepted },
    { name: "Origin equals Host", request: small({ host: "app.example:8080", origin: "http://app.example:8080" }), expected: accepted },
    { name: "Origin with another port", request: small({ host: "app.example:8080", origin: "http://app.example" }), expected: crossOrigin },
    { name: "Origin of another site", request: small({ origin: "https://evil.example" }), expected: crossOrigin },
    { name: "Origin null", request: small({ origin: "null" }), expected: crossOrigin },
    {
      name: "forged X-Forwarded-Host",
      request: small({ host: "app.example", origin: "https://evil.example", "x-forwarded-host": "evil.example" }),
      expected: crossOrigin,
    },
    {
      name: "trusted origin",
      request: small({ "sec-fetch-site": "cross-site", origin: "https://admin.example.com" }),
      expected: accepted,
    },
    {
      name: "trusted origin with another scheme",
      request: small({ "sec-fetch-site": "cross-site", origin: "http://admin.example.com" }),
      expected: crossOrigin,
    },
    { name: "GET from another site", request: get("/docs", { "sec-fetch-site": "cross-site", origin: "https://evil.example" }), expected: ok({ slug: [] }) },
    { name: "DELETE without a body", request: { method: "DELETE", path: "/lab/reply", headers: { "sec-fetch-site": "cross-site" } }, expected: crossOrigin },
    { name: "the origin before the size", request: limit(limited(65), { "sec-fetch-site": "cross-site" }), expected: crossOrigin },
  ],

  streams: [
    { name: "chunks", request: get("/lab/events/done?after=3"), expected: stream([...played(3), ["done", {}]]) },
    { name: "no chunks", request: get("/lab/events/done"), expected: stream([["done", {}]]) },
    {
      name: "with a body",
      request: json("POST", "/chat", { prompt: "one  two" }),
      expected: stream([["data", { index: 0, text: "one" }], ["data", { index: 1, text: "two" }], ["done", {}]]),
    },
    ...[0, 1].map((after): Case => {
      const { status, body, headers } = stream([...played(after), ["done", {}]], 202);
      return {
        name: `status, headers, and cookies, ${after} chunks`,
        request: get(`/lab/events/headers?after=${after}`),
        expected: {
          status: after ? status : 201,
          body,
          headers: { ...headers, "x-demo": after ? "yes" : "late" },
          cookies: [
            { name: "first", value: "abc123", path: "/", "max-age": "60", httponly: true },
            { name: "second", value: "2", path: "/api" },
            // Without a chunk, the response only starts when the handler has returned.
            ...(after ? [] : [{ name: "late", value: "1", path: "/" }]),
          ],
        },
      };
    }),
    ...failsBothWays("not-found", error(404, "NOT_FOUND", "not found")),
    ...failsBothWays("domain-with-data", error(409, "OUT_OF_STOCK", "Only 2 left", { available: 2, warehouses: [] })),
    ...failsBothWays("domain-without-data", error(418, "TEAPOT", "I am a teapot")),
    ...failsBothWays("unregistered", internal),
    ...failsBothWays("ordinary", internal),
    ...failsBothWays("panic", internal),
    { name: "invalid query", request: get("/lab/events/done?after=11"), expected: invalid("after") },
    { name: "invalid body", request: json("POST", "/chat", { prompt: "" }), expected: invalid("body.prompt") },
    { name: "broken JSON", request: json("POST", "/chat", "{"), expected: badRequest },
    { name: "wrong content type", request: json("POST", "/chat", {}, { "content-type": "text/plain" }), expected: wrongType },
    { name: "cross-site", request: json("POST", "/chat", {}, { "sec-fetch-site": "cross-site" }), expected: crossOrigin },
  ],

  uploads: [
    { name: "one file", request: sent(title, upload("file", "a.txt")), expected: uploaded(info(upload("file", "a.txt"))) },
    {
      name: "all fields, with several files",
      request: sent(
        upload("photos", "same.txt", "second"),
        { name: "tags", value: "b" },
        upload("file", "data.bin", BINARY, "application/x-demo; v=1"),
        { name: "note", value: "" },
        upload("photos", "same.txt", "first"),
        { name: "tags", value: "✓ a\r\nb" },
        { name: "count", value: "3" },
        { name: "flag", value: "false" },
        upload("extra", "empty.txt", ""),
        { name: "title", value: "Größe 😀" },
        upload("photos", "large.bin", LARGE),
        { name: "nope", value: "x" },
        upload("nope", "nope.txt"),
      ),
      expected: uploaded(info(upload("", "data.bin", BINARY, "application/x-demo; v=1")), {
        title: "Größe 😀",
        note: "",
        count: 3,
        flag: false,
        tags: ["b", "✓ a\r\nb"],
        extra: info(upload("", "empty.txt", "")),
        photos: [upload("", "same.txt", "second"), upload("", "same.txt", "first"), upload("", "large.bin", LARGE)].map((part) => info(part)),
      }),
    },
    {
      name: "two files of 1.5 MB, which Go stores on disk",
      request: sent(upload("file", "1", LARGE), title, upload("extra", "2", LARGE.subarray(1)), upload("photos", "3")),
      expected: uploaded(info(upload("", "1", LARGE)), {
        extra: info(upload("", "2", LARGE.subarray(1))),
        photos: [info(upload("", "3"))],
      }),
    },
    {
      name: "optional file inputs without a file, as browsers send them",
      request: sent(title, upload("file", "a.txt"), upload("extra", "", "", "application/octet-stream"), upload("photos", "", "", "application/octet-stream")),
      expected: uploaded(info(upload("file", "a.txt"))),
    },
    {
      name: "required file input without a file",
      request: sent(title, upload("file", "", "", "application/octet-stream")),
      expected: invalid("file"),
    },
    { name: "a file without a name, but with content", request: sent(title, upload("file", "")), expected: uploaded(info(upload("", ""))) },
    {
      name: "the first of repeated values",
      request: sent(title, { name: "title", value: "other" }, upload("file", "1.txt", "1"), upload("file", "2.txt", "2")),
      expected: uploaded(info(upload("file", "1.txt", "1"))),
    },
    {
      name: "an empty file input before a file",
      request: sent(title, upload("file", "", ""), upload("file", "a.txt")),
      expected: uploaded(info(upload("file", "a.txt"))),
    },
    {
      name: "a file without a content type",
      request: sent(title, { name: "file", filename: "a", value: "x" }),
      expected: uploaded(info({ ...upload("file", "a", "x"), type: "" })),
      differs: {
        why: "Accepted in the design: the form parser of the runtime uses text/plain, as RFC 7578 says.",
        ts: uploaded(info(upload("file", "a", "x"))),
      },
    },
    named("non-ASCII", "Größe ✓ 😀.txt", "Größe ✓ 😀.txt"),
    named("quotes and line breaks", "a%22b%0D%0Ac.txt", 'a"b\r\nc.txt'),
    named("percent", "100%25 %C3%A9.txt", "100%25 %C3%A9.txt"),
    named("backslash", "C:\\dir\\new.txt", "C:\\dir\\new.txt"),
    named("path", "../../etc/passwd", "passwd"),
    named("only dots", "..", ".."),
    named("semicolon", "a; name=title; b=.txt", "a; name=title; b=.txt"),

    { name: "missing fields", request: sent({ name: "nope", value: "x" }), expected: invalid("title", "file") },
    { name: "empty form", request: sent(), expected: invalid("title", "file") },
    { name: "no body", request: { method: "POST", path: "/lab/upload" }, expected: invalid("title", "file") },
    { name: "empty form for optional fields", request: form("/lab/upload/success", []), expected: ok({ size: 0 }) },
    { name: "no body for optional fields", request: { method: "POST", path: "/lab/upload/success" }, expected: ok({ size: 0 }) },
    {
      name: "text for files, and files for text",
      request: sent(upload("title", "a.txt"), upload("note", "a.txt"), upload("tags", "a.txt"), { name: "file", value: "x" }, { name: "extra", value: "" }, { name: "photos", value: "x" }),
      expected: invalid("title", "note", "tags.0", "file", "extra", "photos.0"),
    },
    {
      name: "values of the wrong type",
      request: sent(title, { name: "count", value: "x" }, { name: "flag", value: "on" }, upload("file", "a.txt")),
      expected: invalid("count", "flag"),
    },
    {
      name: "broken rules",
      request: sent({ name: "title", value: "" }, { name: "count", value: "-1" }, upload("file", "a.txt")),
      expected: invalid("title", "count"),
    },

    { name: "JSON", request: json("POST", "/lab/upload", { title: "t" }), expected: wrongType },
    {
      name: "a form without files in another encoding",
      request: { method: "POST", path: "/lab/upload", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "title=t" },
      expected: wrongType,
    },
    { name: "no content type", request: { ...sent(title), headers: {} }, expected: wrongType },
    { name: "no boundary", request: { ...sent(title), headers: { "content-type": "multipart/form-data" } }, expected: badRequest },
    { name: "another boundary", request: { ...sent(title), headers: { "content-type": "multipart/form-data; boundary=x" } }, expected: cutOff },
    {
      name: "an encoded file name, which forms do not allow",
      request: form("/lab/upload", [title, upload("file", "a.txt")], (body) =>
        Buffer.from(body.toString("latin1").replace('filename="a.txt"', "filename*=UTF-8''a.txt"), "latin1"),
      ),
      expected: badRequest,
    },
    { name: "not a form", request: { ...sent(title), body: "x" }, expected: cutOff },
    // In the headers of the first part, after its value, in the headers of the file, in its content, right
    // after it, and before the end of the last boundary.
    ...[40, 72, 120, 188, 191, 212, 213].map((length) => ({ name: `cut off after ${length} bytes`, request: cut(length), expected: cutOff })),
    { name: "without the last line break", request: cut(214), expected: uploaded(info(upload("file", "a.txt"))) },
    { name: "cut off, chunked", request: { ...cut(188), chunked: true }, expected: cutOff },
    { name: "cross-site", request: { ...sent(title), headers: { "sec-fetch-site": "cross-site" } }, expected: crossOrigin },

    ...sized("/lab/upload/success", "exactly 3 MB", 3 * MEGABYTE, ok({ size: 3 * MEGABYTE - FORM_OVERHEAD })),
    ...sized("/lab/upload/success", "one byte more than 3 MB", 3 * MEGABYTE + 1, tooLarge),
    ...sized("/lab/big/direct", "exactly 20 MB", 20 * MEGABYTE, ok(expect.objectContaining({ size: 20 * MEGABYTE - FORM_OVERHEAD }))),
    ...sized("/lab/upload", "one byte more than the default of 10 MB", 10 * MEGABYTE + 1, tooLarge),
    {
      name: "exactly the default of 10 MB",
      request: formOfSize("/lab/upload", 10 * MEGABYTE),
      expected: ok(expect.objectContaining({ file: expect.objectContaining({ size: 10 * MEGABYTE - FORM_OVERHEAD }) })),
    },
  ],

  downloads: [
    { name: "no name", request: open("whole", { size: "1000" }), expected: file(1000) },
    { name: "5 MB", request: open("whole", { size: "5000000" }), expected: file(5_000_000) },
    { name: "empty file", request: open("whole"), expected: file(0) },
    download("ASCII name", { name: "report 1.csv" }, 'attachment; filename="report 1.csv"'),
    download("inline", { name: "a.txt", inline: "true" }, 'inline; filename="a.txt"'),
    download("inline without a name", { inline: "true" }, "inline"),
    download("non-ASCII name", { name: "Größe ✓.pdf" }, "attachment; filename=\"Gr__e _.pdf\"; filename*=UTF-8''Gr%C3%B6%C3%9Fe%20%E2%9C%93.pdf"),
    download("emoji", { name: "👩‍💻.txt" }, "attachment; filename=\"___.txt\"; filename*=UTF-8''%F0%9F%91%A9%E2%80%8D%F0%9F%92%BB.txt"),
    download("quotes, backslash, and percent", { name: 'a"b\\c%41;d.txt' }, "attachment; filename=\"a_b_c_41;d.txt\"; filename*=UTF-8''a%22b%5Cc%2541%3Bd.txt"),
    download(
      "name with an injected header",
      { name: "a\r\nSet-Cookie: x=1\r\n\r\n<b>" },
      "attachment; filename=\"a__Set-Cookie: x=1____<b>\"; filename*=UTF-8''a%0D%0ASet-Cookie%3A%20x%3D1%0D%0A%0D%0A%3Cb%3E",
    ),
    {
      name: "content type",
      request: open("whole", { size: "10", type: "text/csv; charset=utf-8" }),
      expected: file(10, { "content-type": "text/csv; charset=utf-8" }),
    },
    {
      name: "content type with an injected header",
      request: open("whole", { size: "10", type: "text/csv\r\nX-Demo: yes" }),
      expected: { ...error(500, "INTERNAL_SERVER_ERROR"), headers: { "content-type": "application/json", "x-demo": undefined, "content-disposition": undefined } },
    },
    {
      name: "status, headers, and cookies",
      request: open("headers", { size: "10", name: "a.txt" }),
      expected: {
        ...file(10, { "content-disposition": 'attachment; filename="a.txt"', "content-length": undefined, "x-demo": "yes", "cache-control": "private, max-age=5" }),
        status: 202,
        cookies: [
          { name: "first", value: "abc123", path: "/", "max-age": "60", httponly: true },
          { name: "second", value: "2", path: "/api" },
        ],
      },
    },
    { name: "error of the handler", request: open("not-found"), expected: error(404, "NOT_FOUND", "not found") },
    { name: "error before the first byte", request: open("error"), expected: internal },
    { name: "panic before the first byte", request: open("panic"), expected: internal },
    { name: "domain error before the first byte", request: open("domain"), expected: error(409, "OUT_OF_STOCK", "Only 2 left", { available: 2 }) },
    { name: "invalid query", request: open("whole", { size: "x" }), expected: invalid("size") },
  ],

  guards: [
    ...guardedRequest("JSON", json("POST", GUARD, { text: "hi" }), guarded(ok({ user: "alice", text: "hi" }))),
    ...guardedRequest("an invalid body", json("POST", GUARD, { text: "" }), invalid("body.text")),
    ...guardedRequest("broken JSON", json("POST", GUARD, "{"), badRequest),
    ...guardedRequest("a wrong content type", json("POST", GUARD, "{}", { "content-type": "text/plain" }), wrongType),
    ...guardedRequest("JSON, the handler fails", json("POST", GUARD, { text: "conflict" }), failedAfterGuard),

    ...guardedRequest("a stream", json("PATCH", GUARD, { chunks: 1 }), guarded(stream([["data", { user: "alice" }], ["done", {}]]))),
    ...guardedRequest("a stream with an invalid body", json("PATCH", GUARD, { chunks: 11 }), invalid("body.chunks")),
    ...guardedRequest("a stream, the handler fails", json("PATCH", GUARD, { chunks: 0 }), failedAfterGuard),

    ...guardedRequest("a file", get(`${GUARD}?size=10`), guarded(file(10))),
    ...guardedRequest("a file with an invalid query", get(`${GUARD}?size=x`), invalid("size")),
    ...guardedRequest("a file, the handler fails", get(`${GUARD}?size=0`), failedAfterGuard),

    ...guardedRequest("an upload", form(GUARD, [upload("file", "a.txt")], undefined, "PUT"), guarded(ok({ user: "alice", size: 7 }))),
    ...guardedRequest("an upload without the file", form(GUARD, [title], undefined, "PUT"), invalid("file")),

    // Without a session, so a guard that runs first would answer 401.
    { name: "JSON from another site", request: json("POST", GUARD, { text: "hi" }, CROSS_SITE), expected: crossOrigin },
    { name: "a stream from another site", request: json("PATCH", GUARD, { chunks: 1 }, CROSS_SITE), expected: crossOrigin },
    { name: "an upload from another site", request: { ...form(GUARD, [], undefined, "PUT"), headers: CROSS_SITE }, expected: crossOrigin },

    { name: "a guard that returns nil or null", request: { method: "POST", path: `${GUARD}/empty` }, expected: emptyGuard },
    { name: "a guard that returns false", request: { method: "DELETE", path: `${GUARD}/empty` }, expected: emptyGuard },
  ],

  queries: [
    { name: "only the required value", request: get("/lab/query?q=a"), expected: ok({ q: "a", page: 0, strict: null, tags: [] }) },
    {
      name: "all values",
      request: get("/lab/query?q=a&page=2&strict=false&tags=x&tags=y&labels=z"),
      expected: ok({ q: "a", page: 2, strict: false, tags: ["x", "y"], labels: ["z"] }),
    },
    { name: "empty text", request: get("/lab/query?q="), expected: ok({ q: "", page: 0, strict: null, tags: [] }) },
    { name: "name without a value", request: get("/lab/query?q"), expected: ok({ q: "", page: 0, strict: null, tags: [] }) },
    { name: "missing value", request: get("/lab/query"), expected: invalid("q") },
    { name: "the first of repeated values", request: get("/lab/query?q=a&q=b"), expected: ok({ q: "a", page: 0, strict: null, tags: [] }) },
    { name: "arrays with an empty text", request: get("/lab/query?q=a&tags=&labels="), expected: ok({ q: "a", page: 0, strict: null, tags: [""], labels: [""] }) },
    { name: "order and duplicates in an array", request: get("/lab/query?tags=b&q=a&tags=a&tags=b"), expected: ok({ q: "a", page: 0, strict: null, tags: ["b", "a", "b"] }) },
    { name: "plus and escapes", request: get("/lab/query?q=a+b%2Bc%26d%3D"), expected: ok({ q: "a b+c&d=", page: 0, strict: null, tags: [] }) },
    { name: "unicode", request: get("/lab/query?q=%E2%9C%93%F0%9F%98%80&tags=%C3%A9"), expected: ok({ q: "✓😀", page: 0, strict: null, tags: ["é"] }) },
    { name: "broken escapes stay as they are", request: get("/lab/query?q=100%&tags=%ZZ&tags=%2"), expected: ok({ q: "100%", page: 0, strict: null, tags: ["%ZZ", "%2"] }) },
    { name: "escape that is not UTF-8", request: get("/lab/query?q=a%FFb"), expected: ok({ q: "a\uFFFDb", page: 0, strict: null, tags: [] }) },
    { name: "semicolon is not a separator", request: get("/lab/query?q=a;page=2"), expected: ok({ q: "a;page=2", page: 0, strict: null, tags: [] }) },
    { name: "unknown names are ignored", request: get("/lab/query?q=a&nope=1&__proto__=2"), expected: ok({ q: "a", page: 0, strict: null, tags: [] }) },
    { name: "names are case-sensitive", request: get("/lab/query?Q=a"), expected: invalid("q") },
    { name: "wrong types", request: get("/lab/query?q=a&page=x&strict=1"), expected: invalid("page", "strict") },
    { name: "fraction for an integer", request: get("/lab/query?q=a&page=1.5"), expected: invalid("page") },
    { name: "broken rule", request: get("/lab/query?q=a&page=-1"), expected: invalid("page") },
    { name: "rule for the whole query", request: get("/lab/query?q=a&from=2&to=1"), expected: invalid("") },
    {
      name: "empty text for a number",
      request: get("/lab/query?q=a&from="),
      expected: invalid("from"),
      differs: {
        why: "The schema uses z.coerce.number(), and Number(\"\") is 0.",
        ts: ok({ q: "a", page: 0, strict: null, tags: [] }),
      },
    },
    {
      name: "hexadecimal number",
      request: get("/lab/query?q=a&page=0x10"),
      expected: invalid("page"),
      differs: {
        why: "The schema uses z.coerce.number(), and Number(\"0x10\") is 16.",
        ts: ok({ q: "a", page: 16, strict: null, tags: [] }),
      },
    },
  ],
};

/** What a caller gets from one runtime, in the form that the tests compare. */
export function expectedFor(item: Case, runtime: "go" | "ts", mode: Mode): Expected {
  const expected = (runtime === "ts" && item.differs?.ts) || resolve(item.expected, mode);
  return { body: undefined, headers: {}, cookies: [], ...expected };
}

export const resolve = (expected: Case["expected"], mode: Mode) =>
  typeof expected === "function" ? expected(mode) : expected;
