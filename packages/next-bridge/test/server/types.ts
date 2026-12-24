// Checked by `pnpm typecheck`. Every @ts-expect-error is a mistake that defineHandler, defineStream, or defineFile must reject.
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import * as v from "valibot";
import { z } from "zod";
import type { TypesOf } from "../../src/codegen/ir";
import { defineError, defineFile, defineGuard, defineHandler, defineStream, ErrNotFound, type Jsonify, onInternalError } from "../../src/server/index";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assert = <T extends true>(_value?: T) => {};

const ErrLocked = defineError("LOCKED", 423);
const ErrStock = defineError<{ available: number }>()("INSUFFICIENT_STOCK", 409);

// ---------------------------------------------------------------------------
// Jsonify
// ---------------------------------------------------------------------------

type Tree = { at: Date; children: Tree[]; parent?: Tree };
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
class Money {
  constructor(
    readonly amount: number,
    readonly currency: string,
  ) {}
  toJSON(): { amount: string; at: Date } {
    return { amount: `${this.amount} ${this.currency}`, at: new Date() };
  }
}
class User {
  name = "";
  createdAt = new Date();
  greet(): string {
    return this.name;
  }
}
interface Post {
  id: string;
  status: "draft" | "published";
  author: { id: string } | null;
  createdAt: Date;
  publishedAt?: Date;
}

assert<Equal<Jsonify<Date>, string>>();
assert<Equal<Jsonify<string | number | boolean | null>, string | number | boolean | null>>();
assert<Equal<Jsonify<undefined>, undefined>>();
assert<Equal<Jsonify<void>, undefined>>();
assert<Equal<Jsonify<unknown>, unknown>>();
assert<Equal<Jsonify<any>, any>>();
assert<Equal<Jsonify<never>, never>>();
assert<Equal<Jsonify<bigint>, never>>();
assert<Equal<Jsonify<{ n: bigint }>, { n: never }>>();
assert<Equal<Jsonify<{ a: unknown; b: any; c?: unknown }>, { a: unknown; b: any; c?: unknown }>>();
assert<Equal<Jsonify<{ a: string | undefined; b?: Date; c: undefined }>, { a?: string; b?: string }>>();
assert<Equal<Jsonify<{ a: 1; f(): void; g: () => void; h: typeof Date; [Symbol.iterator]: 1 }>, { a: 1 }>>();
assert<Equal<Jsonify<{ a: string | (() => void) }>, { a?: string }>>();
assert<Equal<Jsonify<User>, { name: string; createdAt: string }>>();
assert<Equal<Jsonify<Money>, { amount: string; at: string }>>();
assert<Equal<Jsonify<{ price: Money; site: URL }>, { price: { amount: string; at: string }; site: string }>>();
assert<Equal<Jsonify<[Date, number, undefined]>, [string, number, null]>>();
// An optional element may also be passed as `undefined`, which arrives as null.
assert<Equal<Jsonify<[a: Date, b?: number]>, [a: string, b?: number | null]>>();
assert<Equal<Jsonify<readonly Date[]>, readonly string[]>>();
assert<Equal<Jsonify<(Date | undefined)[]>, (string | null)[]>>();
assert<Equal<Jsonify<unknown[]>, unknown[]>>();
assert<Equal<Jsonify<any[]>, any[]>>();
assert<
  Equal<Jsonify<{ ok: true; at: Date } | { ok: false; why?: string }>, { ok: true; at: string } | { ok: false; why?: string }>
>();
assert<Equal<Jsonify<Record<string, Date>>, { [x: string]: string }>>();
assert<Equal<Jsonify<{ m: Map<string, number>; s: Set<number> }>, { m: {}; s: {} }>>();
assert<
  Equal<
    Jsonify<Post>,
    { id: string; status: "draft" | "published"; author: { id: string } | null; createdAt: string; publishedAt?: string }
  >
>();
assert<Equal<Jsonify<Tree>["children"][number]["children"][number]["at"], string>>();
assert<Equal<NonNullable<Jsonify<Tree>["parent"]>["at"], string>>();
declare const json: Json;
const sameJson: Jsonify<Json> = json;

// ---------------------------------------------------------------------------
// TypesOf
// ---------------------------------------------------------------------------

const full = defineHandler({
  params: z.object({ id: z.string() }),
  query: z.object({ page: z.string().transform(Number), tags: z.array(z.string()).optional() }),
  body: z.object({ title: z.string().default("x"), at: z.string().transform((value) => new Date(value)) }),
  arrays: ["tags"],
  errors: [ErrLocked, ErrStock],
  handler: async function update({ params, query, body, request, res }) {
    assert<Equal<typeof params, { id: string }>>();
    assert<Equal<typeof query, { page: number; tags?: string[] | undefined }>>();
    assert<Equal<typeof body, { title: string; at: Date }>>();
    assert<Equal<typeof request.cookies extends { get: any } ? true : false, true>>();
    res.status(201);
    return { id: params.id, at: body.at, note: undefined as string | undefined };
  },
});
// The caller sees schema inputs and JSON output.
assert<
  Equal<
    TypesOf<typeof full>,
    {
      params: { id: string };
      query: { page: string; tags?: string[] | undefined };
      form: {};
      body: { title?: string | undefined; at: string };
      output: { id: string; at: string; note?: string };
      errors: { LOCKED: undefined; INSUFFICIENT_STOCK: { available: number } };
    }
  >
>();

const empty = defineHandler({ handler: async function signOut() {} });
assert<
  Equal<TypesOf<typeof empty>, { params: {}; query: {}; form: {}; body: undefined; output: undefined; errors: {} }>
>();

const valibot = defineHandler({
  params: v.object({ id: v.string() }),
  query: v.object({ tags: v.optional(v.array(v.string())), page: v.pipe(v.string(), v.transform(Number)) }),
  body: v.optional(v.object({ title: v.string() })),
  arrays: ["tags"],
  handler: async function read({ query, body }) {
    assert<Equal<typeof query.page, number>>();
    return body?.title ?? null;
  },
});
assert<Equal<TypesOf<typeof valibot>["query"], { tags?: string[] | undefined; page: string }>>();
assert<Equal<TypesOf<typeof valibot>["body"], { title: string } | undefined>>();
assert<Equal<TypesOf<typeof valibot>["output"], string | null>>();

// A synchronous handler, and one that is declared elsewhere and takes only what it needs.
async function show({ params }: { params: { slug?: string[] | undefined } }): Promise<string[]> {
  return params.slug ?? [];
}
const declared = defineHandler({ params: z.object({ slug: z.array(z.string()).optional() }), handler: show });
assert<Equal<TypesOf<typeof declared>["output"], string[]>>();

const throws = defineHandler({
  errors: [ErrStock],
  handler: async function reserve() {
    if (Math.random() > 1) throw ErrNotFound.new("Gone");
    throw ErrStock.new({ available: 2 }, "Not enough stock");
  },
});
assert<Equal<TypesOf<typeof throws>["output"], never>>();

// A loose schema has an index signature, which is not a collision.
defineHandler({
  params: z.object({ id: z.string() }),
  query: z.looseObject({ sort: z.string() }),
  handler: async function loose() {},
});
// `unknown` input: whether it is an array cannot be known, so listing it is allowed but not required.
defineHandler({
  query: z.object({ page: z.coerce.number(), ids: z.preprocess((value) => value, z.array(z.string())) }),
  arrays: ["ids"],
  handler: async function coerce() {},
});

// ---------------------------------------------------------------------------
// defineStream
// ---------------------------------------------------------------------------

const stream = defineStream({
  params: z.object({ id: z.string() }),
  query: z.object({ tags: z.array(z.string()) }),
  body: z.object({ at: z.string().transform((value) => new Date(value)) }),
  arrays: ["tags"],
  errors: [ErrLocked, ErrStock],
  handler: async function* chat({ params, query, body, request, res, signal }) {
    assert<Equal<typeof params, { id: string }>>();
    assert<Equal<typeof query, { tags: string[] }>>();
    assert<Equal<typeof body, { at: Date }>>();
    assert<Equal<typeof signal, AbortSignal>>();
    assert<Equal<typeof request.cookies extends { get: any } ? true : false, true>>();
    res.status(201);
    yield { text: "a", at: body.at, note: undefined as string | undefined };
  },
});
// The output is one chunk.
assert<
  Equal<
    TypesOf<typeof stream>,
    {
      params: { id: string };
      query: { tags: string[] };
      form: {};
      body: { at: string };
      output: { text: string; at: string; note?: string };
      errors: { LOCKED: undefined; INSUFFICIENT_STOCK: { available: number } };
    }
  >
>();

type Token = { type: "text"; text: string } | { type: "end"; at: Date };
const union = defineStream({
  handler: async function* tokens(): AsyncGenerator<Token> {
    yield { type: "text", text: "a" };
  },
});
assert<Equal<TypesOf<typeof union>["output"], { type: "text"; text: string } | { type: "end"; at: string }>>();

const mixed = defineStream({
  handler: async function* mixed() {
    yield { text: "a" };
    if (Math.random() > 1) return;
    yield null;
    yield Promise.resolve(1 as number);
  },
});
assert<Equal<TypesOf<typeof mixed>["output"], { text: string } | null | number>>();

const anything = defineStream({
  handler: async function* anything({ request }) {
    yield await request.json();
  },
});
assert<Equal<TypesOf<typeof anything>["output"], any>>();
const something = defineStream({
  handler: async function* something() {
    yield JSON.parse("1") as unknown;
  },
});
assert<Equal<TypesOf<typeof something>["output"], unknown>>();
const nothing = defineStream({ handler: async function* nothing() {} });
assert<Equal<TypesOf<typeof nothing>["output"], never>>();

// ---------------------------------------------------------------------------
// form and defineFile
// ---------------------------------------------------------------------------

const upload = defineHandler({
  params: z.object({ id: z.string() }),
  form: z.object({ title: z.string().transform(Number), file: z.instanceof(File), more: z.array(z.file()).optional() }),
  arrays: ["more"],
  handler: async function upload({ params, form }) {
    assert<Equal<typeof params, { id: string }>>();
    assert<Equal<typeof form.title, number>>();
    assert<Equal<typeof form.file, File>>();
    assert<Equal<typeof form.more, File[] | undefined>>();
    return { at: new Date() };
  },
});
assert<Equal<TypesOf<typeof upload>["form"]["title"], string>>();
assert<Equal<TypesOf<typeof upload>["form"]["file"], File>>();
assert<Equal<TypesOf<typeof upload>["form"]["more"], File[] | undefined>>();
assert<Equal<TypesOf<typeof upload>["query"], {}>>();
assert<Equal<TypesOf<typeof upload>["body"], undefined>>();
assert<Equal<TypesOf<typeof upload>["output"], { at: string }>>();

const valibotUpload = defineStream({
  form: v.object({ files: v.array(v.file()) }),
  arrays: ["files"],
  handler: async function* scan({ form }) {
    assert<Equal<typeof form, { files: File[] }>>();
    yield form.files.length;
  },
});
assert<Equal<TypesOf<typeof valibotUpload>["form"], { files: File[] }>>();

const download = defineFile({
  params: z.object({ id: z.string() }),
  query: z.object({ tags: z.array(z.string()) }),
  arrays: ["tags"],
  errors: [ErrLocked],
  handler: async function download({ params, query, request, res }) {
    assert<Equal<typeof query, { tags: string[] }>>();
    assert<Equal<typeof request.cookies extends { get: any } ? true : false, true>>();
    res.status(200);
    return { filename: `${params.id}.csv`, contentType: "text/csv", body: "a,b", inline: true };
  },
});
assert<
  Equal<
    TypesOf<typeof download>,
    {
      params: { id: string };
      query: { tags: string[] };
      form: {};
      body: undefined;
      output: Blob;
      errors: { LOCKED: undefined };
    }
  >
>();
const convert = defineFile({
  form: z.object({ file: z.file() }),
  handler: async function convert({ form }) {
    return { body: form.file, filename: form.file.name };
  },
});
assert<Equal<TypesOf<typeof convert>["form"], { file: File }>>();
assert<Equal<TypesOf<typeof convert>["output"], Blob>>();

// The type of toWeb() does not match the global ReadableStream.
defineFile({
  handler: async function node() {
    return { body: Readable.toWeb(createReadStream("a")) as ReadableStream<Uint8Array> };
  },
});
defineFile({ handler: async function buffer() { return { body: Buffer.from("a") }; } });
defineFile({ handler: async function view() { return { body: new Uint8Array(1) }; } });
defineFile({ handler: async function buffer() { return { body: new ArrayBuffer(1) }; } });
defineFile({ handler: function sync() { return { body: "a" }; } });
defineFile({
  handler: async function either() {
    if (Math.random() > 1) throw ErrNotFound.new("Gone");
    return Math.random() > 1 ? { body: "a" } : { body: new Blob([]).stream(), filename: "a" };
  },
});

// ---------------------------------------------------------------------------
// before and defineGuard
// ---------------------------------------------------------------------------

type Account = { name: string };
declare const session: Account | null;
declare function maybeAccount(): Promise<Account | null>;
declare function isSignedIn(): Promise<boolean>;

const requireAccount = defineGuard(async (request, res) => {
  assert<Equal<typeof request.cookies extends { get: any } ? true : false, true>>();
  res.setCookie("seen", "1");
  if (!session) throw ErrNotFound.new("Gone");
  return session;
});
assert<Equal<ReturnType<typeof requireAccount>, Promise<Account>>>();
assert<Equal<Parameters<typeof requireAccount>["length"], 1>>();

// Like the content of a JWT.
declare function claims(): Promise<{ sub?: string; [name: string]: unknown }>;
declare function untyped(): Promise<any>;
defineHandler({ before: defineGuard(claims), handler: async function inline() {} });
defineHandler({ before: claims, handler: async function inline() {} });
defineGuard(untyped);

// `true` stays a literal, and is accepted without an annotation.
const requireKey = defineGuard(async () => true);
assert<Equal<ReturnType<typeof requireKey>, Promise<true>>>();
const requireNothing = defineGuard(async () => {
  throw ErrNotFound.new("Gone");
});
defineHandler({ before: requireNothing, handler: async function closed() {} });
defineHandler({ before: async () => ({ name: "a" }), handler: async function inline() {} });
defineHandler({ before: async () => "id", handler: async function inline() {} });

// The option does not change what is inferred from the others.
const guarded = defineHandler({
  before: async (request, res) => {
    res.headers.set("x-url", request.url);
    return true;
  },
  params: z.object({ id: z.string() }),
  body: z.object({ at: z.string().transform((value) => new Date(value)) }),
  errors: [ErrLocked],
  handler: async function update({ params, body, request }) {
    assert<Equal<typeof params, { id: string }>>();
    const account = await requireAccount(request);
    assert<Equal<typeof account, Account>>();
    return { at: body.at, name: account.name };
  },
});
assert<
  Equal<
    TypesOf<typeof guarded>,
    {
      params: { id: string };
      query: {};
      form: {};
      body: { at: string };
      output: { at: string; name: string };
      errors: { LOCKED: undefined };
    }
  >
>();
defineStream({
  before: requireAccount,
  handler: async function* chat({ request }) {
    yield (await requireAccount(request)).name;
  },
});
defineFile({ before: requireKey, handler: async function download() { return { body: "a" }; } });

onInternalError((error, request) => {
  assert<Equal<typeof error, unknown>>();
  request.cookies.get("session");
});
// A tracker that returns an ID, and a listener that is async.
onInternalError(() => "id");
onInternalError(async () => {});

// ---------------------------------------------------------------------------
// Rejected
// ---------------------------------------------------------------------------

// @ts-expect-error "id" is in both params and query
defineHandler({
  params: z.object({ id: z.string() }),
  query: z.object({ id: z.string(), sort: z.string() }),
  handler: async function collision() {},
});

// @ts-expect-error the same with Valibot
defineHandler({
  params: v.object({ id: v.string() }),
  query: v.object({ id: v.string() }),
  handler: async function collision() {},
});

// @ts-expect-error "id" is only in one member of the union
defineHandler({
  params: z.object({ id: z.string() }),
  query: z.union([z.object({ id: z.string() }), z.object({ sort: z.string() })]),
  handler: async function collision() {},
});

// @ts-expect-error "body" in query collides with the JSON body
defineHandler({
  query: z.object({ body: z.string() }),
  body: z.object({ title: z.string() }),
  handler: async function collision() {},
});

// @ts-expect-error "tags" is an array, so it must be in arrays
defineHandler({
  query: z.object({ tags: z.array(z.string()), page: z.string() }),
  handler: async function missingArrays() {},
});

defineHandler({
  query: z.object({ tags: z.array(z.string()).optional(), ids: z.array(z.string()) }),
  // @ts-expect-error "ids" is missing
  arrays: ["tags"],
  handler: async function incompleteArrays() {},
});

// @ts-expect-error the same with Valibot
defineHandler({
  query: v.object({ tags: v.optional(v.array(v.string())) }),
  handler: async function missingArrays() {},
});

defineHandler({
  query: z.object({ page: z.string() }),
  // @ts-expect-error "page" is not an array
  arrays: ["page"],
  handler: async function wrongArrays() {},
});

defineHandler({
  // @ts-expect-error "query" does not exist without a query schema
  handler: async function noSchema({ query }) {
    return query;
  },
});

// @ts-expect-error a chunk cannot be undefined
defineStream({
  handler: async function* chat() {
    yield undefined;
  },
});
// @ts-expect-error a chunk may be undefined
defineStream({
  handler: async function* chat() {
    yield Math.random() > 1 ? { text: "a" } : undefined;
  },
});
// @ts-expect-error a chunk cannot be a function
defineStream({
  handler: async function* chat() {
    yield () => 1;
  },
});
// @ts-expect-error not a generator
defineStream({ handler: async function chat() {} });
// @ts-expect-error not async
defineStream({ handler: function* chat() {} });
defineStream({
  // @ts-expect-error the returned value would be lost
  handler: async function* chat() {
    yield 1;
    return 2;
  },
});
// @ts-expect-error "id" is in both params and query
defineStream({
  params: z.object({ id: z.string() }),
  query: z.object({ id: z.string() }),
  handler: async function* collision() {},
});
// @ts-expect-error "tags" is an array, so it must be in arrays
defineStream({
  query: z.object({ tags: z.array(z.string()) }),
  handler: async function* missingArrays() {},
});
defineHandler({
  // @ts-expect-error only defineStream has a signal
  handler: async function read({ signal }) {
    return signal;
  },
});

// @ts-expect-error "id" is in both params and form
defineHandler({
  params: z.object({ id: z.string() }),
  form: z.object({ id: z.string() }),
  handler: async function collision() {},
});
// @ts-expect-error query and form cannot be combined
defineHandler({ query: z.object({ a: z.string() }), form: z.object({ b: z.string() }), handler: async function both() {} });
// @ts-expect-error body and form cannot be combined
defineHandler({ body: z.object({ a: z.string() }), form: z.object({ b: z.string() }), handler: async function both() {} });
// @ts-expect-error the same for a file
defineFile({ body: z.object({}), form: z.object({}), handler: async function both() { return { body: "" }; } });
// @ts-expect-error "files" is an array, so it must be in arrays
defineHandler({ form: z.object({ files: z.array(z.file()) }), handler: async function missingArrays() {} });
defineHandler({
  form: z.object({ file: z.file() }),
  // @ts-expect-error "file" is not an array
  arrays: ["file"],
  handler: async function wrongArrays() {},
});
defineHandler({
  // @ts-expect-error "form" does not exist without a form schema
  handler: async function noSchema({ form }) {
    return form;
  },
});
// @ts-expect-error no body
defineFile({ handler: async function download() { return { filename: "a" }; } });
// @ts-expect-error nothing is returned
defineFile({ handler: async function download() {} });
// @ts-expect-error a Response is not a file
defineFile({ handler: async function download() { return new Response("a"); } });
// @ts-expect-error the body may be null
defineFile({ handler: async function download() { return { body: (await fetch("https://a.test")).body }; } });
// @ts-expect-error a Node.js stream must be converted
defineFile({ handler: async function download() { return { body: createReadStream("a") }; } });

// @ts-expect-error the result may be null
defineHandler({ before: maybeAccount, handler: async function open() {} });
// @ts-expect-error the result may be false
defineHandler({ before: isSignedIn, handler: async function open() {} });
// @ts-expect-error the result is false
defineHandler({ before: async () => false, handler: async function open() {} });
// @ts-expect-error nothing is returned
defineHandler({ before: async () => {}, handler: async function open() {} });
// @ts-expect-error the result may be undefined
defineHandler({ before: async () => session?.name, handler: async function open() {} });
// @ts-expect-error a guard is async
defineHandler({ before: () => ({ name: "a" }), handler: async function open() {} });
// @ts-expect-error the result may be null, and the guard is not async
defineHandler({ before: () => session, handler: async function open() {} });
// @ts-expect-error the same for a stream
defineStream({ before: maybeAccount, handler: async function* open() { yield 1; } });
// @ts-expect-error the same for a file
defineFile({ before: isSignedIn, handler: async function open() { return { body: "" }; } });
// @ts-expect-error the result may be null
defineGuard(maybeAccount);
// @ts-expect-error the result may be false
defineGuard(isSignedIn);
// @ts-expect-error nothing is returned
defineGuard(async () => {});
// @ts-expect-error the result may be undefined
defineGuard(async () => session?.name);
// @ts-expect-error a rejection must be thrown
defineGuard(async () => Response.json({}, { status: 401 }));
// @ts-expect-error a rejection must be thrown, also if the guard returns a user otherwise
defineGuard(async () => session ?? ErrNotFound.new("Gone"));
// @ts-expect-error a guard is async
defineGuard(() => true);
// @ts-expect-error the user cannot be null, so the handler needs no check
defineGuard<Account | null>(maybeAccount);

// @ts-expect-error data is required
ErrStock.new("Not enough stock");
// @ts-expect-error data has the wrong type
ErrStock.new({ available: "2" }, "Not enough stock");
// @ts-expect-error this error has no data
ErrLocked.new({ by: "a" }, "Locked");

export { sameJson };
