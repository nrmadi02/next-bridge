import { describe, expect, it } from "vitest";
import type { Manifest } from "../../src/codegen/ir";
import { buildRequest } from "../../src/client/request";
import { fixture, manifestOf } from "./helpers";

const build = (manifest: Manifest, input?: unknown) => {
  const [id, op] = Object.entries(manifest.operations)[0]!;
  return buildRequest(manifest, { ...op, id }, input);
};
const path = (manifest: Manifest, input?: unknown) => build(manifest, input).path;

const getById = fixture("get-by-id.ts");
const list = fixture("query-array.ts");
const read = fixture("catch-all.ts"); // basePath "/docs", trailingSlash
const show = fixture("optional-catch-all.ts");
const reserve = fixture("domain-error.ts");
const signOut = fixture("no-input.ts");

describe("path", () => {
  it("accepts an object and the short form", () => {
    expect(path(getById, { id: "123" })).toBe("/api/post/123");
    expect(path(getById, "123")).toBe("/api/post/123");
    expect(path(getById, 123)).toBe("/api/post/123");
    expect(path(getById, 0)).toBe("/api/post/0");
  });

  it("encodes a value as one segment", () => {
    expect(path(getById, "a/b c?d#é%2F")).toBe("/api/post/a%2Fb%20c%3Fd%23%C3%A9%252F");
    expect(path(getById, "%2e%2e")).toBe("/api/post/%252e%252e");
    expect(path(getById, "...")).toBe("/api/post/...");
  });

  it("encodes static segments", () => {
    const manifest = manifestOf({ x: { segments: ["api", "é b", "stock-items"] } });
    expect(path(manifest)).toBe("/api/%C3%A9%20b/stock-items");
  });

  it.each(["", ".", ".."])("rejects the segment %j", (value) => {
    expect(() => path(getById, value)).toThrow(TypeError);
    expect(() => path(getById, { id: value })).toThrow(/post\.getById: path parameter "id"/);
    expect(() => path(read, { path: ["a", value] })).toThrow(/"path\.1" must not be/);
    expect(() => path(show, { slug: [value] })).toThrow(TypeError);
  });

  it.each([undefined, null, Number.NaN, Infinity, {}, ["a"]])("rejects the param %j", (value) => {
    expect(() => path(getById, { id: value })).toThrow(TypeError);
  });

  it("encodes each element of a catch-all", () => {
    expect(path(read, { path: ["a/b", "c d"] })).toBe("/docs/api/files/a%2Fb/c%20d/");
    expect(path(show, { slug: ["a", "b"] })).toBe("/api/docs/a/b");
  });

  it("requires an element only for a required catch-all", () => {
    expect(() => path(read, { path: [] })).toThrow(/at least one element/);
    expect(() => path(read, {})).toThrow(/must be an array/);
    expect(path(show, { slug: [] })).toBe("/api/docs");
    expect(path(show, {})).toBe("/api/docs");
    expect(path(show)).toBe("/api/docs");
  });

  it("rejects a string or a hole in a catch-all", () => {
    expect(() => path(read, "a")).toThrow(/input must be an object/);
    expect(() => path(read, { path: "a/b" })).toThrow(/must be an array/);
    // The hole is on purpose.
    expect(() => path(read, { path: ["a", , "b"] })).toThrow(/"path\.1"/);
  });

  it("follows Next's trailing slash rule for file-like paths", () => {
    expect(path(read, { path: ["a.d", "b"] })).toBe("/docs/api/files/a.d/b/");
    expect(path(read, { path: ["a", "b.txt"] })).toBe("/docs/api/files/a/b.txt");
    expect(path({ ...getById, trailingSlash: true }, "me@example.com")).toBe(
      "/api/post/me%40example.com",
    );
    expect(path({ ...show, trailingSlash: true })).toBe("/api/docs/");
  });

  it("rejects the short form without exactly one param", () => {
    const two = manifestOf({
      x: { segments: ["api", { name: "a", catchAll: false }, { name: "b", catchAll: false }] },
    });
    expect(() => path(two, "1")).toThrow(/input must be an object, got string/);
    expect(() => path(signOut, "1")).toThrow(TypeError);
    expect(() => path(getById, null)).toThrow(/got null/);
    expect(() => path(getById, ["1"])).toThrow(/got an array/);
  });
});

describe("params, as the server gets them", () => {
  const params = (manifest: Manifest, input?: unknown) => build(manifest, input).params;

  it("are decoded texts", () => {
    expect(params(getById, "a/b c?é%2F")).toEqual({ id: "a/b c?é%2F" });
    expect(params(getById, 5)).toEqual({ id: "5" });
    expect(params(read, { path: ["a/b", 2] })).toEqual({ path: ["a/b", "2"] });
  });

  it("have no key for an absent optional catch-all", () => {
    expect(params(show)).toEqual({});
    expect(params(show, { slug: [] })).toEqual({});
  });

  it("lose the prefix that Next removes, once", () => {
    expect(params(getById, "_NEXTSEP_x")).toEqual({ id: "x" });
    expect(params(getById, "_NEXTSEP__NEXTSEP_x")).toEqual({ id: "_NEXTSEP_x" });
    expect(params(getById, "x_NEXTSEP_")).toEqual({ id: "x_NEXTSEP_" });
    expect(params(read, { path: ["_NEXTSEP_x", "y", "_NEXTSEP_z"] })).toEqual({ path: ["x", "y", "z"] });
    expect(path(getById, "_NEXTSEP_x")).toBe("/api/post/_NEXTSEP_x");
  });
});

describe("query", () => {
  it("repeats array keys and skips undefined", () => {
    expect(path(list, { tags: ["a b", "c&d"], page: 2, draft: false, x: undefined })).toBe(
      "/api/post?tags=a+b&tags=c%26d&page=2&draft=false",
    );
    expect(path(list, { tags: [], q: "" })).toBe("/api/post?q=");
    expect(path(list)).toBe("/api/post");
  });

  it("sends dates as ISO strings and bigint as digits", () => {
    expect(path(list, { since: new Date(0), id: 9007199254740993n })).toBe(
      "/api/post?since=1970-01-01T00%3A00%3A00.000Z&id=9007199254740993",
    );
  });

  it.each([null, Number.NaN, -Infinity, {}, new Date("x"), [["a"]], [undefined], [null], () => 1])(
    "rejects %s",
    (value) => {
      expect(() => path(list, { q: value })).toThrow(/post\.list: query parameter "q"/);
    },
  );

  it("follows the trailing slash", () => {
    expect(path({ ...list, basePath: "/docs", trailingSlash: true }, { q: 1 })).toBe(
      "/docs/api/post/?q=1",
    );
  });

  it("keeps params and body out of the query", () => {
    const manifest = manifestOf({
      x: {
        method: "POST",
        segments: ["api", { name: "id", catchAll: false }],
        input: "query",
        body: true,
      },
    });
    expect(build(manifest, { id: "1", body: { a: 1 }, q: "x" })).toEqual({
      path: "/api/1?q=x",
      params: { id: "1" },
      query: new URLSearchParams({ q: "x" }),
      body: '{"a":1}',
    });
  });

  it("treats `body` as a query key if the operation has no body", () => {
    expect(path(list, { body: "x" })).toBe("/api/post?body=x");
  });

  it("ignores unknown keys if the operation has no query", () => {
    expect(path(getById, { id: "1", extra: "x" })).toBe("/api/post/1");
  });
});

describe("body", () => {
  it("is JSON, or absent if undefined", () => {
    expect(build(reserve, { sku: "a", body: { n: 1, d: new Date(0), u: undefined } }).body).toBe(
      '{"n":1,"d":"1970-01-01T00:00:00.000Z"}',
    );
    expect(build(reserve, { sku: "a", body: null }).body).toBe("null");
    expect(build(reserve, { sku: "a", body: undefined }).body).toBeUndefined();
    expect(build(reserve, "a").body).toBeUndefined();
  });

  it("must be convertible to JSON", () => {
    expect(() => build(reserve, { sku: "a", body: () => 1 })).toThrow(TypeError);
    expect(() => build(reserve, { sku: "a", body: 1n })).toThrow(TypeError);
  });
});

describe("form", () => {
  const manifest = manifestOf({
    "post.upload": {
      method: "POST",
      segments: ["api", { name: "id", catchAll: false }],
      input: "form",
    },
  });
  const entries = (input?: unknown) => [...(build(manifest, input).body as FormData).entries()];

  it("has every field except the params", () => {
    const { path, body } = build({ ...manifest, basePath: "/docs" }, { id: "1", album: "a b", body: "x" });
    expect(path).toBe("/docs/api/1");
    expect([...(body as FormData)]).toEqual([
      ["album", "a b"],
      ["body", "x"],
    ]);
  });

  it("is sent even without fields", () => {
    expect(entries("1")).toEqual([]);
    expect(entries({ id: "1", album: undefined, tags: [] })).toEqual([]);
  });

  it("uses the text rules of the query for scalars and dates", () => {
    const input = { id: "1", n: 0, b: false, big: 9007199254740993n, at: new Date(0), empty: "" };
    expect(entries(input)).toEqual([
      ["n", "0"],
      ["b", "false"],
      ["big", "9007199254740993"],
      ["at", "1970-01-01T00:00:00.000Z"],
      ["empty", ""],
    ]);
  });

  it("keeps files and repeats the key of arrays", async () => {
    const a = new File(["a"], "é.txt", { type: "text/plain" });
    const sent = entries({ id: "1", photos: [a, new Blob(["b"])], tags: ["x", 2] });
    expect(sent.map(([name]) => name)).toEqual(["photos", "photos", "tags", "tags"]);
    const [first, second] = sent.map(([, value]) => value as File);
    expect(first).toMatchObject({ name: "é.txt", type: "text/plain" });
    expect(await first?.text()).toBe("a");
    expect(second?.name).toBe("blob");
    expect(await second?.text()).toBe("b");
    expect(sent.slice(2).map(([, value]) => value)).toEqual(["x", "2"]);
  });

  it.each([null, Number.NaN, {}, new Date("x"), [["a"]], [undefined], [null], () => 1])(
    "rejects %s",
    (value) => {
      expect(() => entries({ id: "1", photo: value })).toThrow(TypeError);
      expect(() => entries({ id: "1", photo: value })).toThrow(
        /post\.upload: form field "photo" must be a file, string/,
      );
    },
  );

  it("does not accept a file in the query", () => {
    expect(() => path(list, { q: new Blob([]) })).toThrow(/query parameter "q" must be a string/);
  });
});
