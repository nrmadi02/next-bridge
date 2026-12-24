import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createClient, type SchemaOptions, type ValidationIssue } from "../../src/client";
import type { ManifestOperation, Validators } from "../../src/codegen/ir";
import { defineHandler } from "../../src/server";
import { manifestOf, rejection } from "./helpers";

const id = { name: "id", catchAll: false } as const;
const slug = { name: "slug", catchAll: "required" } as const;
const string = { kind: "string" };
const integer = { kind: "integer", format: "int" };
const min = (param: number) => ({ rule: "min", param });

function clientOf(op: Partial<ManifestOperation>, check?: object): any {
  const validators = { version: 1, types: [], operations: check ? { call: check } : {} } as Validators;
  return (createClient(manifestOf({ call: { method: "POST", ...op } }), { validators }) as any).call;
}
const goClient = (op: Partial<ManifestOperation>, check: object) => clientOf(op, { runtime: "go", ...check });
const tsClient = (op: Partial<ManifestOperation>, check: object) => clientOf(op, { runtime: "ts", ...check });

const check = (call: any, input: unknown, options?: SchemaOptions) => call.schema(options)["~standard"].validate(input);
/** The paths of a result that must not be a promise. */
function pathsOf(result: any): string[] {
  expect(result).not.toBeInstanceOf(Promise);
  return (result.issues ?? []).map(({ path }: { path: string[] }) => path.join("."));
}

const goPost = {
  path: [{ name: "id", type: string, rules: [min(2)] }],
  body: {
    name: "body",
    type: {
      kind: "struct",
      fields: [
        { name: "title", type: string, rules: [min(3)] },
        { name: "count", type: integer, rules: [min(1)] },
        { name: "tags", type: { kind: "array", items: string }, rules: [min(1), { rule: "dive", rules: [min(2)] }] },
      ],
    },
  },
};
const tsPost = {
  params: z.object({ id: z.string().min(2) }),
  body: z.object({ title: z.string().min(3), count: z.number().min(1), tags: z.array(z.string().min(2)).min(1) }),
};
const post = { segments: ["api", id], body: true };
const posts = [
  ["Go", goClient(post, goPost)],
  ["TS", tsClient(post, tsPost)],
] as const;
const valid = { id: "xx", body: { title: "yyy", count: 1, tags: ["ab"] } };

describe.each(posts)("schema() of a %s route", (_, call) => {
  it("is a Standard Schema", () => {
    expect(call.schema()["~standard"]).toMatchObject({ version: 1, vendor: "next-bridge" });
  });

  it("gives back the same object at once", () => {
    const result = check(call, valid);
    expect(result).toStrictEqual({ value: valid });
    expect(result.value).toBe(valid);
  });

  it("reports everything at once, with paths as arrays", () => {
    const result = check(call, { id: "x", body: { title: "y", count: 1, tags: ["ab", "c"] } });
    expect(result.issues.map(({ path }: any) => path)).toEqual([["id"], ["body", "title"], ["body", "tags", "1"]]);
  });

  it("reports a missing field and broken rules together, and each path once", () => {
    const paths = ["body.count", "body.tags", "body.title", "id"];
    expect(pathsOf(check(call, { id: "x", body: { title: "y" } })).sort()).toEqual(paths);
    expect(pathsOf(check(call, { id: "", body: { title: "y", count: NaN, tags: [] } })).sort()).toEqual(paths);
  });

  it("agrees with validate() on valid and invalid input", async () => {
    expect((await call.validate(valid)).ok).toBe(true);
    expect((await call.validate({ ...valid, id: "x" })).ok).toBe(false);
    expect(await rejection(call.validate({ ...valid, id: "" }))).toBeInstanceOf(TypeError);
  });
});

describe("validate() and calls of a Go route", () => {
  it("still stop at the first phase, like Go", async () => {
    const { error } = await posts[0][1].validate({ id: "x", body: { title: "y" } });
    expect(error.data.issues.map(({ path }: ValidationIssue) => path)).toEqual(["body.count", "body.tags"]);
  });
});

describe("the kind of result", () => {
  const input = { body: { name: "taken" } };
  const thenable = (paths: string[]): StandardSchemaV1 => ({
    "~standard": {
      version: 1,
      vendor: "test",
      validate: () => ({
        then: (resolve: (result: unknown) => void) => resolve({ issues: paths.map((path) => ({ message: "no", path: [path] })) }),
      }) as any,
    },
  });

  it("is a promise for an async schema", async () => {
    const call = tsClient({ body: true }, { body: z.object({ name: z.string().refine(async (name) => name !== "taken") }) });
    const result = check(call, input);
    expect(result).toBeInstanceOf(Promise);
    expect(await result).toEqual({ issues: [{ message: expect.any(String), path: ["body", "name"] }] });
    const free = { body: { name: "free" } };
    expect((await check(call, free)).value).toBe(free);
  });

  it("waits for every thenable, in the browser and on the server", async () => {
    const call = tsClient({ body: true }, { body: thenable(["name"]) });
    expect(pathsOf(await check(call, input))).toEqual(["body.name"]);
    expect((await call.validate(input)).error.data.issues).toEqual([{ path: "body.name", message: "no" }]);
    expect(await statusOf({ body: thenable(["name"]) })).toBe(400);
  });

  it("is at once and valid if a schema throws, and later if it rejects", async () => {
    const failing = (validate: () => any) => tsClient({ body: true }, { body: { "~standard": { version: 1, vendor: "test", validate } } });
    const throws = failing(() => { throw new Error("only on the server"); });
    expect(check(throws, input)).toEqual({ value: input });
    expect(await check(failing(() => Promise.reject(new Error("offline"))), input)).toEqual({ value: input });
  });
});

const statusOf = async (schemas: object): Promise<number> => {
  const handler = defineHandler({ ...schemas, handler: async function call() { return 1; } } as any) as any;
  const request = new Request("http://test.local/api", {
    method: "POST",
    body: "{}",
    headers: { "content-type": "application/json" },
  });
  return (await handler(request as NextRequest, { params: Promise.resolve({}) })).status;
};

describe("a schema on the server", () => {
  afterEach(() => vi.restoreAllMocks());

  it("that throws leaves no unhandled rejection of another one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const schema = (validate: () => any) => ({ "~standard": { version: 1, vendor: "test", validate } });
    const status = await statusOf({
      params: schema(() => Promise.reject(new Error("first"))),
      body: schema(() => { throw new Error("second"); }),
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    process.off("unhandledRejection", unhandled);
    expect(status).toBe(500);
    expect(unhandled).not.toHaveBeenCalled();
  });
});

describe("values that cannot be sent", () => {
  const list = (items: object, ...rules: object[]) => ({ name: "tags", type: { kind: "array", items }, rules });
  const queries = [
    ["Go", goClient({ method: "GET", input: "query" }, { query: [{ name: "page", type: integer }, { ...list(integer, min(2)), optional: true }] })],
    ["TS", tsClient({ method: "GET", input: "query" }, { query: z.object({ page: z.coerce.number(), tags: z.array(z.coerce.number()).min(2) }), arrays: ["tags"] })],
  ] as const;

  it.each(queries)("are issues in a query (%s)", async (_, call) => {
    expect(check(call, { page: NaN, tags: [1, 2] })).toEqual({
      issues: [{ path: ["page"], message: "must be a string, finite number, boolean, or date, got NaN" }],
    });
    // The others keep their index, and the length does not change.
    expect(pathsOf(check(call, { page: 1, tags: [null, "x"] }))).toEqual(["tags.0", "tags.1"]);
    expect(pathsOf(check(call, { page: 1, tags: [null] }))).toEqual(["tags.0", "tags"]);
    expect(pathsOf(check(call, { page: null, tags: null }))).toEqual(["page", "tags"]);
    expect((await rejection(call.validate({ page: NaN }))).message).toBe(
      'next-bridge: call: query parameter "page" must be a string, finite number, boolean, or date, got NaN',
    );
  });

  const file = z.custom<File>((value) => value instanceof File);
  it.each([
    ["Go", goClient({ input: "form" }, { form: [{ name: "photo", type: { kind: "upload" } }, { name: "album", type: string, rules: [min(3)] }] })],
    ["TS", tsClient({ input: "form" }, { form: z.object({ photo: file, album: z.string().min(3) }) })],
  ])("are issues in a form, beside others (%s)", (_, call) => {
    const result = check(call, { photo: null, album: "x" });
    expect(pathsOf(result)).toEqual(["photo", "album"]);
    expect(result.issues[0].message).toBe("must be a file, string, finite number, boolean, or date, got null");
    const input = { photo: new File(["x"], "x.png"), album: "abc" };
    expect(check(call, input).value).toBe(input);
  });

  it.each(posts)("are one issue for each path parameter (%s)", async (_, call) => {
    for (const value of ["", ".", "..", null, undefined, NaN, {}]) {
      expect(pathsOf(check(call, { ...valid, id: value }))).toEqual(["id"]);
      expect(await rejection(call.validate({ ...valid, id: value }))).toBeInstanceOf(TypeError);
    }
    expect(check(call, { ...valid, id: "" }).issues).toEqual([{ path: ["id"], message: 'must not be ""' }]);
  });

  it.each(posts)("are found in a text that has no URL form (%s)", async (_, call) => {
    expect(pathsOf(check(call, { id: "\ud800", body: { ...valid.body, title: "y" } }))).toEqual(["id", "body.title"]);
    expect(pathsOf(check(call, { ...valid, id: "a\u{1f600}" }))).toEqual([]);
    expect((await rejection(call.validate({ ...valid, id: "\ud800" }))).message).toBe(
      'next-bridge: call: path parameter "id" must not contain half of a surrogate pair',
    );
  });

  it.each([
    ["Go", goClient({ segments: ["api", slug] }, { path: [{ name: "slug", type: { kind: "array", items: string }, rules: [min(1), { rule: "dive", rules: [min(2)] }] }] })],
    ["TS", tsClient({ segments: ["api", slug] }, { params: z.object({ slug: z.array(z.string().min(2)).min(1) }) })],
  ])("are issues at the element of a catch-all (%s)", async (_, call) => {
    expect(pathsOf(check(call, { slug: ["ab", ""] }))).toEqual(["slug.1"]);
    expect(pathsOf(check(call, { slug: ["", "a"] }))).toEqual(["slug.0", "slug.1"]);
    expect(pathsOf(check(call, { slug: [""] }))).toEqual(["slug.0"]);
    for (const value of [[], "ab", null, undefined]) expect(pathsOf(check(call, { slug: value }))).toEqual(["slug"]);
    expect((await rejection(call.validate({ slug: ["ab", ""] }))).message).toBe(
      'next-bridge: call: path parameter "slug.1" must not be ""',
    );
  });

  it("are issues without a validator, too", () => {
    expect(pathsOf(check(clientOf(post), { id: "" }))).toEqual(["id"]);
    expect(pathsOf(check(clientOf({ input: "query" }), { __proto__: null, constructor: "x", a: null }))).toEqual(["a"]);
  });
});

describe("input that is wrong as a whole", () => {
  const circular: any = {};
  circular.self = circular;
  let deep: unknown = [];
  for (let i = 0; i < 100_000; i++) deep = [deep];
  const throwing = (error: unknown) => ({ get id() { throw error; } });
  const inputs: [string, unknown][] = [
    ["null", null],
    ["an array", []],
    ["a function", () => {}],
    ["a circular body", { id: "xx", body: circular }],
    ["a bigint in the body", { id: "xx", body: { a: 1n } }],
    ["a body without JSON", { id: "xx", body: () => {} }],
    ["a body that is nested too deeply", { id: "xx", body: deep }],
    ["a getter that throws", throwing(new Error("no"))],
    ["a getter that throws null", throwing(null)],
    ["a getter that throws an object that throws", throwing({ get message() { throw 1; } })],
  ];
  describe.each(posts)("%s", (_, call) => {
    it.each(inputs)("%s is one issue without a path", (_, input) => {
      expect(check(call, input)).toEqual({ issues: [{ path: [], message: expect.any(String) }] });
    });
  });

  it("is explained like in the TypeError", () => {
    expect(check(posts[0][1], null).issues[0].message).toBe("next-bridge: call: input must be an object, got null");
  });
});

describe("message", () => {
  it.each(posts)("replaces texts, and gets only path and message (%s)", (_, call) => {
    const input = { id: "", body: { title: "y", count: 1, tags: ["ab"] } };
    const texts = check(call, input).issues.map(({ message }: any) => message);
    const message = vi.fn(({ path }: ValidationIssue) => (path === "body.title" ? "Too short" : undefined));
    expect(check(call, input, { message }).issues).toEqual([
      { path: ["id"], message: texts[0] },
      { path: ["body", "title"], message: "Too short" },
    ]);
    expect(message.mock.calls).toEqual([[{ path: "id", message: texts[0] }], [{ path: "body.title", message: texts[1] }]]);
  });

  it("may be empty, and is not called for valid input", () => {
    const message = vi.fn(() => "");
    expect(check(posts[0][1], valid, { message })).toEqual({ value: valid });
    expect(message).not.toHaveBeenCalled();
    expect(check(posts[0][1], { ...valid, id: "x" }, { message }).issues[0].message).toBe("");
    expect(pathsOf(check(posts[0][1], { ...valid, id: "x" }, {}))).toEqual(["id"]);
  });

  it("gets an empty path for the input as a whole", () => {
    expect(check(posts[0][1], null, { message: ({ path }) => `at "${path}"` })).toEqual({ issues: [{ path: [], message: 'at ""' }] });
  });
});

it("does not keep what a schema changes", () => {
  const call = tsClient({ body: true }, { body: z.object({ at: z.string().transform((text) => text.length) }) });
  const input = { body: { at: "abc" } };
  expect(check(call, input).value).toBe(input);
  expect(input).toEqual({ body: { at: "abc" } });
});

it("exists like validate(): with validators, and for operations with input", () => {
  const operations = {
    json: { segments: ["api", id] },
    file: { kind: "file", segments: ["api", id] },
    stream: { kind: "stream", method: "POST", body: true },
    none: {},
  } as const;
  const manifest = manifestOf(operations as any);
  const withValidators: any = createClient(manifest, { validators: { version: 1, types: [], operations: {} } });
  const without: any = createClient(manifest);
  for (const name of ["json", "file", "stream"]) {
    expect(withValidators[name].schema).toBeTypeOf("function");
    expect(without[name].schema).toBeUndefined();
  }
  expect(withValidators.none.schema).toBeUndefined();
});

it("works for a stream", () => {
  const call = goClient({ ...post, kind: "stream" }, goPost);
  expect(pathsOf(check(call, { ...valid, id: "x" }))).toEqual(["id"]);
  expect(check(call, valid).value).toBe(valid);
});
