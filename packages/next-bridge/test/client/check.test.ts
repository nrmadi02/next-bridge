import { getEventListeners } from "node:events";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { BridgeError, createClient } from "../../src/client";
import type { ManifestOperation, TsCheck, Validators } from "../../src/codegen/ir";
import { defineHandler } from "../../src/server";
import { manifestOf, rejection, TestServer } from "./helpers";

const server = new TestServer();
beforeAll(() => server.start());
afterAll(() => server.stop());
beforeEach(() => {
  server.reset();
  vi.stubGlobal("location", new URL(`${server.url}/some/page`));
});
afterEach(() => vi.unstubAllGlobals());

const id = { name: "id", catchAll: false } as const;
const manifest = manifestOf({
  "go.create": { method: "POST", segments: ["api", id], body: true },
  "go.watch": { kind: "stream", method: "POST", segments: ["api", id], body: true },
  "go.download": { kind: "file", segments: ["api", id] },
  "go.ping": {},
  "go.unknown": { segments: ["api", id] },
  "ts.create": { method: "POST", segments: ["api", id], body: true },
  toString: { segments: ["api", id] },
});
const uuidLike = { name: "id", type: { kind: "string" }, rules: [{ rule: "min", param: 2 }] } as const;
const title = { name: "title", type: { kind: "string" }, rules: [{ rule: "min", param: 3 }] } as const;
const goCheck = {
  runtime: "go" as const,
  path: [uuidLike as any],
  body: { name: "body", type: { kind: "struct" as const, fields: [title as any] } },
};
const validators: Validators = {
  version: 1,
  types: [],
  operations: {
    "go.create": goCheck,
    "go.watch": goCheck,
    "go.download": { runtime: "go", path: [uuidLike as any] },
    "ts.create": {
      runtime: "ts",
      params: z.object({ id: z.string().min(2) }),
      body: z.object({ title: z.string().min(3) }),
    },
  },
};
const api: any = createClient(manifest, { validators });
const invalid = { id: "x", body: { title: "y" } };
const valid = { id: "xx", body: { title: "yyy" } };

function expectInvalid(error: any, ...paths: string[]): void {
  expect(error).toBeInstanceOf(BridgeError);
  expect(error).toMatchObject({ code: "VALIDATION_ERROR", message: "The input is not valid" });
  expect(error.status).toBeUndefined();
  expect(error.data.issues).toEqual(paths.map((path) => ({ path, message: expect.any(String) })));
}

/** Reads the whole stream. */
async function read(stream: AsyncIterable<unknown>): Promise<void> {
  for await (const _ of stream);
}

describe("invalid input", () => {
  it.each(["go", "ts"])("is stopped before the request, in every way to call %s", async (runtime) => {
    const { create } = api[runtime];
    const paths = ["id", "body.title"];
    expectInvalid(await rejection(create(invalid)), ...paths);
    expectInvalid(await rejection(create.withMeta(invalid)), ...paths);
    const safe = await create.safe(invalid);
    expect(safe.ok).toBe(false);
    expectInvalid(safe.error, ...paths);
    const validated = await create.validate(invalid);
    expect(validated).toEqual({ ok: false, error: safe.error });
    expectInvalid(validated.error, ...paths);
    expect(create.isError(validated.error, "VALIDATION_ERROR")).toBe(true);
    expect(server.requests).toEqual([]);
  });

  it("is stopped for files and streams", async () => {
    expectInvalid(await rejection(api.go.download("x")), "id");
    expectInvalid((await api.go.download.validate("x")).error, "id");
    const stream = api.go.watch.stream(invalid);
    expectInvalid(await rejection(read(stream)), "id", "body.title");
    expectInvalid((await api.go.watch.validate(invalid)).error, "id", "body.title");
    expect(server.requests).toEqual([]);
  });
});

describe("valid input", () => {
  it.each(["go", "ts"])("is sent to %s, but not by validate()", async (runtime) => {
    const { create } = api[runtime];
    expect(await create.validate(valid)).toStrictEqual({ ok: true, data: undefined });
    expect(server.requests).toEqual([]);
    await create(valid);
    expect(server.last).toMatchObject({ method: "POST", url: "/api/xx", body: '{"title":"yyy"}' });
  });

  it("is everything if the operation has no validator", async () => {
    expect(await api.go.unknown.validate("x")).toEqual({ ok: true, data: undefined });
    // Not Object.prototype.toString.
    expect(await api.toString.validate("x")).toEqual({ ok: true, data: undefined });
    await api.go.unknown("x");
    expect(server.requests).toHaveLength(1);
  });
});

describe("validate", () => {
  it("exists only with validators, and for operations with input", () => {
    expect(api.go.ping.validate).toBeUndefined();
    const plain: any = createClient(manifest);
    for (const name of ["create", "watch", "download", "ping"]) expect(plain.go[name].validate).toBeUndefined();
    expect((createClient(manifest, {}) as any).go.create.validate).toBeUndefined();
  });

  it("rejects wrong usage like safe()", async () => {
    for (const member of ["validate", "safe"]) {
      expect(await rejection(api.go.create[member]({ ...valid, id: ".." }))).toBeInstanceOf(TypeError);
      expect(await rejection(api.go.create[member](null))).toBeInstanceOf(TypeError);
    }
  });
});

it("a client without validators sends everything", async () => {
  await (createClient(manifest) as any).go.create(invalid);
  expect(server.requests).toHaveLength(1);
});

it("still explains itself outside a browser", async () => {
  vi.stubGlobal("location", undefined);
  expect((await rejection(api.go.create(invalid))).message).toMatch(/createServerClient/);
  expectInvalid((await api.go.create.validate(invalid)).error, "id", "body.title");
});

describe("cancellation", () => {
  it("wins over invalid input", async () => {
    const reason = new Error("page closed");
    const signal = AbortSignal.abort(reason);
    expect(await rejection(api.go.create(invalid, { signal }))).toBe(reason);
    expect(await rejection(api.go.create.safe(invalid, { signal }))).toBe(reason);
    expect(await rejection(read(api.go.watch.stream(invalid, { signal })))).toBe(reason);
    expect(server.requests).toEqual([]);
  });

  it("ends a stream that is left while a schema runs", async () => {
    const manifest = manifestOf({ call: { kind: "stream", method: "POST", body: true } });
    const body = z.object({}).refine(() => new Promise<boolean>(() => {}));
    const client: any = createClient(manifest, { validators: { version: 1, types: [], operations: { call: { runtime: "ts", body } } } });
    const iterator = client.call.stream({ body: {} })[Symbol.asyncIterator]();
    const next = iterator.next();
    await iterator.return();
    expect(await next).toEqual({ done: true, value: undefined });
    expect(server.requests).toEqual([]);
  });

  it("does not wait for a schema, and leaves no listener", async () => {
    const never = z.object({}).refine(() => new Promise<boolean>(() => {}));
    const client = clientOf({ body: true }, { body: never });
    const controller = new AbortController();
    const { signal } = controller;
    const call = rejection(client({ body: {} }, { signal }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(getEventListeners(signal, "abort")).toHaveLength(1);
    controller.abort();
    expect(await call).toBe(signal.reason);
    expect(getEventListeners(signal, "abort")).toEqual([]);

    const other = new AbortController().signal;
    expectInvalid(await rejection(api.go.create(invalid, { signal: other })), "id", "body.title");
    expect(getEventListeners(other, "abort")).toEqual([]);
  });
});

function clientOf(op: Partial<ManifestOperation>, check: Omit<TsCheck, "runtime">): any {
  const manifest = manifestOf({ call: { method: "POST", ...op } });
  return (createClient(manifest, { validators: { version: 1, types: [], operations: { call: { runtime: "ts", ...check } } } }) as any).call;
}
const pathsOf = async (promise: Promise<any>): Promise<string[]> => {
  const result = await promise;
  return result.ok ? [] : result.error.data.issues.map(({ path }: { path: string }) => path);
};
/** A schema from a function that returns the paths of issues, or throws. */
const schemaOf = (check: (value: any) => string[] | Promise<string[]>): StandardSchemaV1 => ({
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) => {
      const result = (paths: string[]) => (paths.length ? { issues: paths.map((path) => ({ message: "no", path: [path] })) } : { value });
      const paths = check(value);
      return Array.isArray(paths) ? result(paths) : paths.then(result);
    },
  },
});

describe("TS schemas", () => {
  it("can be async", async () => {
    const free = z.object({ name: z.string().refine(async (name) => name !== "taken") });
    const call = clientOf({ body: true }, { body: free });
    expect(await pathsOf(call.safe({ body: { name: "taken" } }))).toEqual(["body.name"]);
    expect(server.requests).toEqual([]);
    expect(await pathsOf(call.safe({ body: { name: "free" } }))).toEqual([]);
    expect(server.requests).toHaveLength(1);
  });

  it.each<[string, () => any]>([
    ["throws", () => { throw new ReferenceError("Buffer is not defined"); }],
    ["rejects", () => Promise.reject(new Error("offline"))],
  ])("are not checked if one of them %s, unlike the others", async (_, fail) => {
    const op = { segments: ["api", id], body: true };
    expect(await pathsOf(clientOf(op, { body: schemaOf(fail) }).safe({ id: "1", body: {} }))).toEqual([]);
    expect(server.requests).toHaveLength(1);
    const call = clientOf(op, { params: schemaOf(() => ["id"]), body: schemaOf(fail) });
    expect(await pathsOf(call.validate({ id: "1", body: {} }))).toEqual(["id"]);
  });

  it("get the values of the request, not of the input", async () => {
    const seen: unknown[] = [];
    const see = schemaOf((value) => (seen.push(value), []));
    const segments = ["api", { name: "path", catchAll: "optional" as const }];
    await clientOf({ segments, body: true, input: "query" }, { params: see, query: see, body: see }).validate({
      path: ["_NEXTSEP_a/b", 1],
      body: { at: new Date(0), gone: undefined, nan: NaN },
      page: 2,
      twice: ["x", "y"],
    });
    expect(seen).toStrictEqual([{ path: ["a/b", "1"] }, { page: "2", twice: "x" }, { at: "1970-01-01T00:00:00.000Z", nan: null }]);

    seen.length = 0;
    await clientOf({ segments, body: true }, { params: see, body: see }).validate();
    expect(seen).toStrictEqual([{}, undefined]);
  });

  it("report in the order of the server, and at most 1000 issues", async () => {
    const many = schemaOf(() => Array.from({ length: 600 }, (_, i) => `${i}`));
    const op = { segments: ["api", id], body: true, input: "query" as const };
    const slow = schemaOf(async () => ["id"]);
    const paths = await pathsOf(clientOf(op, { body: many, query: many, params: slow }).validate({ id: "1", body: 1 }));
    expect(paths).toHaveLength(1000);
    expect(paths.slice(0, 2)).toEqual(["id", "0"]);
    expect(paths.at(-1)).toBe("body.398");
  });
});

// The same schemas behind a real handler, with requests that a browser could make.
describe("the same result as the server", () => {
  const file = z.custom<File>((value) => value instanceof File);
  const bom = "\ufeff";
  const long = z.string().max(2);
  const cases: { name: string; op?: Partial<ManifestOperation>; schemas: any; input: unknown; ok: boolean }[] = [
    { name: "missing list, required", op: { input: "query" }, schemas: { query: z.object({ tags: z.array(z.string()) }), arrays: ["tags"] }, input: {}, ok: true },
    { name: "missing list, with a minimum", op: { input: "query" }, schemas: { query: z.object({ tags: z.array(z.string()).min(1) }), arrays: ["tags"] }, input: {}, ok: false },
    { name: "missing list, optional", op: { input: "query" }, schemas: { query: z.object({ tags: z.array(z.string()).min(1).optional() }), arrays: ["tags"] }, input: {}, ok: true },
    { name: "missing list in a form", op: { input: "form" }, schemas: { form: z.object({ tags: z.array(z.string()), n: z.coerce.number() }), arrays: ["tags"] }, input: { n: 1 }, ok: true },
    { name: "one element of a list", op: { input: "query" }, schemas: { query: z.object({ tags: z.array(z.string()) }), arrays: ["tags"] }, input: { tags: ["a"] }, ok: true },
    { name: "new lines in a form", op: { input: "form" }, schemas: { form: z.object({ a: z.string().max(3) }) }, input: { a: "a\nb\n" }, ok: false },
    { name: "a byte order mark in a form", op: { input: "form" }, schemas: { form: z.object({ a: long }) }, input: { a: `${bom}ab` }, ok: true },
    { name: "a byte order mark in a query", op: { input: "query" }, schemas: { query: z.object({ a: long }) }, input: { a: `${bom}ab` }, ok: false },
    { name: "a byte order mark in a file name", op: { input: "form" }, schemas: { form: z.object({ a: file.refine((file) => file.name === "ab") }) }, input: { a: new File(["x"], `${bom}ab`) }, ok: true },
    { name: "a file without a name and content", op: { input: "form" }, schemas: { form: z.object({ a: file }) }, input: { a: new File([], "") }, ok: false },
    { name: "a Blob", op: { input: "form" }, schemas: { form: z.object({ a: file.refine((file) => file.type === "application/octet-stream") }) }, input: { a: new Blob(["x"]) }, ok: true },
    { name: "a missing body", op: { body: true }, schemas: { body: z.object({}) }, input: undefined, ok: false },
    { name: "an optional body", op: { body: true }, schemas: { body: z.object({}).optional() }, input: undefined, ok: true },
  ];

  it.each(cases)("$name", async ({ op, schemas, input, ok }) => {
    const { arrays = [], ...rest } = schemas;
    const handler = defineHandler({ ...schemas, handler: async function call() { return 1; } } as any) as any;
    let status = 0;
    vi.stubGlobal("fetch", async (request: Request) => {
      const response: Response = await handler(request as NextRequest, { params: Promise.resolve({}) });
      status = response.status;
      return response;
    });
    const { signal } = new AbortController();
    const manifest = manifestOf({ call: { method: "POST", ...op } });
    const result = await (createClient(manifest) as any).call.safe(input, { signal });
    expect(status).toBe(ok ? 200 : 400);
    expect(await pathsOf(clientOf(op!, { ...rest, arrays }).validate(input))).toEqual(await pathsOf(Promise.resolve(result)));
    expect(result.ok).toBe(ok);
  });

  it("does not check a form whose text starts with two byte order marks", async () => {
    // Some versions of Node remove both.
    const call = clientOf({ input: "form" }, { form: z.object({ a: long }) });
    expect(await pathsOf(call.validate({ a: `${bom}${bom}ab` }))).toEqual([]);
  });
});

describe("Go", () => {
  const goClient = (op: Partial<ManifestOperation>, check: object): any =>
    (createClient(manifestOf({ call: op }), {
      validators: { version: 1, types: [], operations: { call: { runtime: "go", ...check } } },
    }) as any).call;
  const text = { kind: "string" };

  it("reads query and form", async () => {
    const check = [{ name: "a", type: { kind: "integer", format: "int32" } }];
    expect(await pathsOf(goClient({ input: "query" }, { query: check }).validate({ a: "x" }))).toEqual(["a"]);
    expect(await pathsOf(goClient({ input: "query" }, { query: check }).validate({ a: "5" }))).toEqual([]);
    const post = { method: "POST", input: "form" } as const;
    expect(await pathsOf(goClient(post, { form: check }).validate({ a: new Blob([]) }))).toEqual(["a"]);
    expect(await pathsOf(goClient(post, { form: check }).validate({ a: 5 }))).toEqual([]);
  });

  it("does not check a query with a name that can make Next lose values", async () => {
    const check = [{ name: "a", type: { kind: "integer", format: "int32" } }];
    const { validate } = goClient({ input: "query" }, { query: check });
    for (const name of ["__proto__", "constructor", "toString", "nxtPid", "nxtIid", "nextInternalLocale"]) {
      expect(await pathsOf(validate(Object.fromEntries([["a", "x"], [name, "1"]])))).toEqual([]);
    }
    expect(await pathsOf(validate({ a: "x", other: "1" }))).toEqual(["a"]);
  });

  it("does not see a parameter that is empty without the prefix of Next", async () => {
    const rules = [{ rule: "min", param: 1 }];
    const single = goClient({ segments: ["api", id] }, { path: [{ name: "id", type: text, optional: true, pointer: true, rules }] });
    expect(await pathsOf(single.validate("_NEXTSEP_"))).toEqual([]);
    const all = goClient(
      { segments: ["api", { name: "id", catchAll: "required" }] },
      { path: [{ name: "id", type: { kind: "array", items: text }, rules: [{ rule: "dive", rules }] }] },
    );
    expect(await pathsOf(all.validate({ id: ["_NEXTSEP_"] }))).toEqual([]);
    expect(await pathsOf(all.validate({ id: ["a", "_NEXTSEP_"] }))).toEqual(["id.1"]);
  });
});
