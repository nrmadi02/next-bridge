import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createServerClient } from "../../src/client/server";
import { fixture, json, manifestOf, rejection, TestServer } from "./helpers";

const next = vi.hoisted(() => ({ headers: vi.fn(), cookies: vi.fn() }));
vi.mock("next/headers", () => next);

const server = new TestServer();
const other = new TestServer();
beforeAll(async () => {
  await server.start();
  await other.start();
});
afterAll(() => {
  server.stop();
  other.stop();
});

const incoming = {
  host: "evil.example.com",
  cookie: "session=abc%3D; theme=dark",
  authorization: "Bearer t",
  "x-request-id": "r1",
  "accept-language": "id",
  "user-agent": "browser",
  origin: "https://evil.example.com",
  "sec-fetch-site": "cross-site",
};
const setCookie = vi.fn();
/** What `cookies()` contains, which differs from the header once a cookie is changed. */
let stored: { name: string; value: string; expires?: Date; maxAge?: number }[] = [];
const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

beforeEach(() => {
  server.reset();
  other.reset();
  vi.clearAllMocks();
  setCookie.mockReset();
  next.headers.mockImplementation(async () => new Headers(incoming));
  next.cookies.mockImplementation(async () => ({ set: setCookie, getAll: () => stored }));
  stored = [
    { name: "session", value: "abc=" },
    { name: "theme", value: "dark" },
  ];
  vi.stubEnv("PORT", String(server.port));
  vi.stubEnv("NEXT_BRIDGE_URL", undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const api: any = createServerClient(fixture("get-by-id.ts"));
const orders: any = createServerClient(fixture("nested-body.ts"));

describe("base URL", () => {
  it("uses PORT, read at call time, and never the Host header", async () => {
    await api.post.getById("1");
    expect(server.last.url).toBe("/api/post/1");
    expect(server.last.headers.host).toBe(`127.0.0.1:${server.port}`);
    vi.stubEnv("PORT", String(other.port));
    await api.post.getById("1");
    expect(other.requests).toHaveLength(1);
  });

  it("prefers NEXT_BRIDGE_URL, then baseUrl", async () => {
    vi.stubEnv("NEXT_BRIDGE_URL", `${other.url}/`);
    await api.post.getById("1");
    expect(other.last.url).toBe("/api/post/1");

    const explicit: any = createServerClient(fixture("get-by-id.ts"), { baseUrl: `${server.url}/app/` });
    await explicit.post.getById("2");
    expect(server.last.url).toBe("/app/api/post/2");
  });

  it("falls back to port 3000", async () => {
    vi.stubEnv("PORT", undefined);
    const fetch = vi.fn(async (..._args: unknown[]) => Response.json(1));
    vi.stubGlobal("fetch", fetch);
    await api.post.getById("1");
    expect(fetch.mock.calls[0]?.[0]).toBe("http://127.0.0.1:3000/api/post/1");
  });

  it.each(["localhost:3000", "example.com", "ftp://example.com"])("rejects %s", async (baseUrl) => {
    const client: any = createServerClient(fixture("get-by-id.ts"), { baseUrl });
    expect(await rejection(client.post.getById.safe("1"))).toBeInstanceOf(TypeError);
  });
});

describe("forwarding", () => {
  it("forwards four headers and nothing else", async () => {
    await orders.orders.create({ body: {} });
    const { headers } = server.last;
    expect(headers).toMatchObject({
      cookie: incoming.cookie,
      authorization: "Bearer t",
      "x-request-id": "r1",
      "accept-language": "id",
      "content-type": "application/json",
    });
    expect(headers["user-agent"]).not.toBe("browser");
    // The server rejects a POST with a foreign origin, and allows one without these headers.
    expect(headers.origin).toBeUndefined();
    expect(headers["sec-fetch-site"]).toBeUndefined();
  });

  it("lets the caller's headers win", async () => {
    await api.post.getById("1", { headers: { Authorization: "Bearer mine" } });
    expect(server.last.headers.authorization).toBe("Bearer mine");
    expect(server.last.headers.cookie).toBe(incoming.cookie);
  });

  it("does not touch the incoming request with forward: false", async () => {
    server.handle = (response) => json(response, 200, 1, { "set-cookie": "a=1" });
    await api.post.getById("1", { forward: false });
    expect(server.last.headers.cookie).toBeUndefined();
    expect(server.last.headers.authorization).toBeUndefined();
    expect(next.headers).not.toHaveBeenCalled();
    expect(next.cookies).not.toHaveBeenCalled();
    expect(warn.mock.calls[0]?.[0]).toMatch(/post\.getById set cookies \(a\).*forward: false/);
  });

  it("does not turn errors from headers() into a result", async () => {
    const dynamic = new Error("Dynamic server usage");
    next.headers.mockRejectedValue(dynamic);
    expect(await rejection(api.post.getById.safe("1"))).toBe(dynamic);
  });
});

describe("caching", () => {
  const spy = () => {
    const fetch = vi.fn(async (..._args: unknown[]) => Response.json(1));
    vi.stubGlobal("fetch", fetch);
    return () => fetch.mock.calls.at(-1)?.[1] as Record<string, unknown>;
  };

  it("is off by default", async () => {
    const init = spy();
    await api.post.getById("1");
    expect(init()).toMatchObject({ cache: "no-store", redirect: "manual" });
    await api.post.getById("1", { forward: false });
    expect(init()).toMatchObject({ cache: "no-store" });
  });

  it("can be used with forward: false", async () => {
    const init = spy();
    await api.post.getById("1", { forward: false, cache: "force-cache" });
    expect(init()).toMatchObject({ cache: "force-cache" });
    await api.post.getById("1", { forward: false, next: { revalidate: 60, tags: ["post"] } });
    expect(init()).toMatchObject({ next: { revalidate: 60, tags: ["post"] } });
    expect(init()).not.toHaveProperty("cache");
  });

  it("is refused when user data is forwarded", async () => {
    for (const options of [{ cache: "force-cache" }, { next: { revalidate: 60 } }]) {
      const error = await rejection(api.post.getById.safe("1", options));
      expect(error).toBeInstanceOf(TypeError);
      expect(error.message).toMatch(/forward: false/);
    }
    expect(server.requests).toEqual([]);
  });

  it("gives the signal to fetch, so React does not share the request", async () => {
    const init = spy();
    const { signal } = new AbortController();
    await api.post.getById("1", { signal });
    expect(init().signal).toBe(signal);
    await api.post.getById("1");
    expect(init()).not.toHaveProperty("signal");
  });
});

it("rejects redirects without following them", async () => {
  server.handle = (response, request) =>
    request.url === "/login"
      ? json(response, 200, "followed")
      : response.writeHead(307, { location: "/login", "set-cookie": "a=1" }).end();
  for (const call of [() => api.post.getById("1"), () => orders.orders.create({ body: {} })]) {
    expect(await rejection(call())).toMatchObject({
      code: "INVALID_RESPONSE",
      status: 307,
      message: expect.stringContaining("a redirect"),
    });
  }
  expect(server.requests).toHaveLength(2);
  expect(setCookie).not.toHaveBeenCalled();
});

it("aborts with the original AbortError", async () => {
  const controller = new AbortController();
  server.handle = () => controller.abort();
  for (const input of ["1", "2"]) {
    const promise = api.post.getById.safe(input, { signal: controller.signal });
    expect(await rejection(promise)).toBe(controller.signal.reason);
  }
});

describe("Set-Cookie", () => {
  const expires = "Wed, 21 Oct 2037 07:28:00 GMT";

  it("applies every cookie with its attributes", async () => {
    server.handle = (response) =>
      json(response, 200, 1, {
        "set-cookie": [
          `session=a%3Db; Path=/; Domain=example.com; Expires=${expires}; Max-Age=60; HttpOnly; Secure; SameSite=Lax; Partitioned; Priority=High`,
          "raw=x=y%; path=/api; samesite=none",
          "gone=; Max-Age=0",
        ],
      });
    await orders.orders.create({ body: {} });
    expect(setCookie.mock.calls).toEqual([
      [
        "session",
        "a=b",
        {
          path: "/",
          domain: "example.com",
          expires: new Date(expires),
          maxAge: 60,
          httpOnly: true,
          secure: true,
          sameSite: "lax",
          partitioned: true,
          priority: "high",
        },
      ],
      ["raw", "x=y%", { path: "/api", sameSite: "none" }],
      ["gone", "", { maxAge: 0 }],
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("ignores invalid attributes and nameless cookies", async () => {
    server.handle = (response) =>
      json(response, 200, 1, {
        "set-cookie": ["a=1; Expires=soon; Max-Age=x; SameSite=x; Path=x; Foo=1", "=x", "x"],
      });
    await api.post.getById("1");
    expect(setCookie.mock.calls).toEqual([["a", "1", {}]]);
  });

  it("is applied for error responses", async () => {
    server.handle = (response) =>
      json(response, 401, { code: "UNAUTHORIZED", message: "x" }, { "set-cookie": "a=; Max-Age=0" });
    expect(await api.post.getById.safe("1")).toMatchObject({ error: { code: "UNAUTHORIZED" } });
    expect(setCookie).toHaveBeenCalledOnce();
  });

  it("warns in development while a Server Component renders", async () => {
    setCookie.mockImplementation(() => {
      throw new Error("Cookies can only be modified in a Server Action or Route Handler.");
    });
    server.handle = (r) => json(r, 200, "ok", { "set-cookie": ["a=1", "b=2"] });
    expect(await api.post.getById("1")).toBe("ok");
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toMatch(/post\.getById set cookies \(a, b\).*Server Action/);

    vi.stubEnv("NODE_ENV", "production");
    expect(await api.post.getById("1")).toBe("ok");
    expect(warn).toHaveBeenCalledOnce();
  });

});

describe("cookies that changed since the request", () => {
  const forwarded = async (cookie: string | undefined, now: typeof stored, options?: object) => {
    const { cookie: _, ...rest } = incoming;
    next.headers.mockImplementation(async () => new Headers({ ...rest, ...(cookie !== undefined && { cookie }) }));
    stored = now;
    await api.post.getById("1", options);
    return server.last.headers.cookie;
  };

  it("sends the new value, as after a login in the same Server Action", async () => {
    const now = [{ name: "theme", value: "dark" }, { name: "session", value: "b=b" }];
    expect(await forwarded("session=alice; theme=dark", now)).toBe("theme=dark; session=b%3Db");
    expect(await forwarded(undefined, [{ name: "session", value: "bob" }])).toBe("session=bob");
  });

  it("does not send a deleted cookie", async () => {
    const deleted = [{ expires: new Date(0) }, { maxAge: 0 }];
    for (const attributes of deleted) {
      const now = [{ name: "session", value: "", ...attributes }, { name: "theme", value: "dark" }];
      expect(await forwarded("session=alice; theme=dark", now)).toBe("theme=dark");
    }
    expect(await forwarded("session=alice", [])).toBeUndefined();
    // Next does not list a value that it cannot decode, but it does list the deletion.
    const gone = [{ name: "session", value: "", expires: new Date(0) }];
    expect(await forwarded("session=100%; theme=dark", [...gone, { name: "theme", value: "dark" }])).toBe("theme=dark");
  });

  it("does not touch the encoding of unchanged cookies", async () => {
    // Next leaves out "bad", because its value cannot be decoded, and reads "flag" as "true".
    const raw = "token=+/8=; bad=100%; flag; session=alice";
    const now = [{ name: "token", value: "+/8=" }, { name: "flag", value: "true" }];
    expect(await forwarded(raw, [...now, { name: "session", value: "alice" }])).toBe(raw);
    expect(await forwarded(raw, [...now, { name: "session", value: "bob" }])).toBe(
      "token=+/8=; bad=100%; flag; session=bob",
    );
  });

  it("prefers an explicit header", async () => {
    const options = { headers: { cookie: "session=other" } };
    expect(await forwarded("session=alice", [{ name: "session", value: "bob" }], options)).toBe("session=other");
  });
});

describe("next build", () => {
  it("explains a failed request", async () => {
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    const closed = new TestServer();
    await closed.start();
    const unused = `http://127.0.0.1:${closed.port}`;
    closed.stop();
    // Whatever listens on PORT now, such as `next dev`, is not the app that is being built.
    for (const url of [undefined, unused]) {
      vi.stubEnv("NEXT_BRIDGE_URL", url);
      const result = await api.post.getById.safe("1", { forward: false });
      expect(result).toMatchObject({ ok: false, error: { code: "NETWORK_ERROR" } });
      expect(result.error.message).toMatch(/not running during `next build`/);
    }
    expect(server.requests).toHaveLength(0);

    vi.stubEnv("NEXT_BRIDGE_URL", `http://127.0.0.1:${server.port}`);
    await api.post.getById("1", { forward: false });
    expect(server.requests).toHaveLength(1);
  });

  it("passes on the errors Next uses to stop a prerender", async () => {
    const { DynamicServerError } = await import(
      "next/dist/client/components/hooks-server-context.js"
    );
    const dynamic = new DynamicServerError("no-store fetch");
    vi.stubGlobal("fetch", async () => {
      throw dynamic;
    });
    expect(await rejection(api.post.getById.safe("1", { forward: false }))).toBe(dynamic);
  });
});

describe("files", () => {
  const files: any = createServerClient(
    manifestOf({
      upload: { method: "POST", input: "form" },
      download: { kind: "file" },
      convert: { kind: "file", method: "POST", input: "form" },
    }),
  );
  const bytes = new Uint8Array(200_000).map((_, i) => i * 7);
  const input = { file: new File([bytes], "é.bin", { type: "image/png" }), tags: ["a", "b"] };
  const expectUpload = async () => {
    const form = await server.last.form();
    expect(form.getAll("tags")).toEqual(["a", "b"]);
    const file = form.get("file") as File;
    expect(file).toMatchObject({ name: "é.bin", type: "image/png" });
    expect(Buffer.from(await file.arrayBuffer()).equals(bytes)).toBe(true);
  };
  const attachment = { "content-disposition": "attachment", "set-cookie": "a=1; Path=/" };

  it("forwards headers and applies cookies for uploads and downloads", async () => {
    server.handle = (response) => json(response, 200, 1, attachment);
    const headers = { "Content-Type": "application/json" };
    for (const call of [
      () => files.upload(input, { headers }),
      () => files.convert(input, { headers }),
      () => files.download(),
    ]) {
      setCookie.mockClear();
      await call();
      expect(server.last.headers).toMatchObject({ cookie: incoming.cookie, authorization: "Bearer t" });
      expect(setCookie.mock.calls).toEqual([["a", "1", { path: "/" }]]);
      if (server.last.method === "POST") await expectUpload();
    }
  });

  it("survives Next's patched fetch, with and without its cache key", async () => {
    const { createPatchedFetcher } = await import("next/dist/server/lib/patch-fetch.js");
    const { IncrementalCache } = await import("next/dist/server/lib/incremental-cache/index.js");
    const generateCacheKey = vi.fn(IncrementalCache.prototype.generateCacheKey);
    const incrementalCache = {
      generateCacheKey,
      lock: async () => () => {},
      get: async () => null,
      set: async () => {},
      resetRequestCache() {},
    };
    const patched = createPatchedFetcher(fetch as any, {
      workAsyncStorage: { getStore: () => ({ route: "/", incrementalCache }) } as any,
      workUnitAsyncStorage: { getStore: () => undefined } as any,
    });
    vi.stubGlobal("fetch", patched);
    server.handle = (response) => json(response, 200, 1, attachment);
    for (const options of [undefined, { forward: false, cache: "force-cache" }]) {
      expect(await files.upload(input, options)).toBe(1);
      await expectUpload();
      expect(await (await files.convert(input, options)).blob.text()).toBe("1");
      await expectUpload();
      expect(await (await files.download(undefined, options)).blob.text()).toBe("1");
    }
    expect(generateCacheKey).toHaveBeenCalledTimes(3);
  });
});
