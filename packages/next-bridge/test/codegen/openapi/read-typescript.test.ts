import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import Module from "node:module";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { openCompiler } from "../../../src/codegen/openapi/compiler";
import { readTypeScript } from "../../../src/codegen/openapi/read-typescript";
import { edit, removeTemporaryFolders } from "../helpers";
import {
  addFiles,
  compilers,
  configure,
  createApp,
  formatDiagnostic,
  operation,
  read,
  readSchemas,
  returning,
  route,
  skippedCompilers,
  testRoute,
  toJson,
} from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
afterAll(removeTemporaryFolders);

const shop = {
  "lib/shop.ts": `import { defineError } from "next-go-bridge/server";
export interface Category {
  name: string;
  parent?: Category;
  children: Category[];
}
/** Not used as a description. */
export type Product = {
  /**
   * The name in the shop.
   *
   * See {@link Category}, {@link Category the category}, and {@link https://example.com the docs}.
   * @example "Chair"
   */
  title: string;
  /** In cents. */
  price?: number;
  category: Category;
  addedAt: Date;
};
export type Page<T> = { items: T[]; total: number };
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export const ErrStock = defineError<{ available: number; until?: Date }>()("OUT_OF_STOCK", 409);
export const ErrLocked = defineError("LOCKED", 423);
export default interface Invoice { id: string; lines: Page<Product> }
`,
  "lib/other.ts": `export type Product = { sku: string };\n`,
  "app/api/products/route.ts": `import { z } from "zod";
import { defineHandler } from "next-go-bridge/server";
import { ErrLocked, ErrStock, type Page, type Product } from "@/lib/shop";
import type { Product as Other } from "@/lib/other";

declare function load<T>(): Promise<T>;

/** Lists the products. */
export const GET = defineHandler({
  query: z.object({
    /** Only these colors. */
    color: z.array(z.enum(["red", "blue"])).optional(),
    page: z.coerce.number().default(1),
    search: z.string(),
  }),
  arrays: ["color"],
  handler: async function list() {
    return load<Page<Product>>();
  },
});

export const POST = defineHandler({
  body: z.object({ title: z.string().transform((text) => text.length), at: z.string().pipe(z.coerce.date()), tags: z.array(z.string()).default([]) }),
  errors: [ErrStock, ErrLocked],
  /** Adds a product. */
  handler: async function create() {
    return load<{ product: Product; others: Page<Other> }>();
  },
});

export const DELETE = defineHandler({ handler: async function clear() {} });
`,
  "app/api/products/[id]/route.ts": `import * as v from "valibot";
import { defineHandler, defineFile } from "next-go-bridge/server";
import type Invoice from "@/lib/shop";
import { update } from "@/lib/handlers";
const params = v.object({ id: v.pipe(v.string(), v.transform(Number)) });
export const PATCH = defineHandler({
  params,
  body: v.optional(v.object({ title: v.optional(v.string(), "none"), size: v.nullish(v.picklist(["s", "m"])) })),
  handler: update,
});
export const GET = defineFile({ params, handler: async function download() { return { body: "" }; } });
export const PUT = defineHandler({ params, handler: async function invoice(): Promise<Invoice | null> { return null; } });
`,
  "lib/handlers.ts": `import type { Json } from "./shop";
/** Changes a product. */
export async function update(): Promise<{ meta: Json; optional?: Json }> { return { meta: 1 }; }
`,
  "app/api/upload/route.ts": `import { z } from "zod";
import { defineHandler } from "next-go-bridge/server";
export const POST = defineHandler({
  form: z.object({
    title: z.string().min(1),
    /** At least one. */
    photos: z.array(z.file()),
    cover: z.instanceof(File).optional(),
    note: z.union([z.file(), z.string()]),
    tags: z.array(z.string()),
  }),
  arrays: ["photos", "tags"],
  handler: async function upload({ form }) { return form.photos.length; },
});
`,
  "app/api/events/route.ts": `import { defineStream } from "next-go-bridge/server";
import type { Category } from "@/lib/shop";
export const GET = defineStream({
  handler: async function* watch(): AsyncGenerator<{ at: Date; category: Category } | { done: true }, void, undefined> {
    yield { done: true };
  },
});
`,
};

describe.each(compilers)("TypeScript $version", ({ version, folder }) => {
  const result = async (code: string, files: Record<string, string> = {}) =>
    read(await createApp({ ...files, [testRoute]: route(code) }, folder));
  const schemasOf = async (code: string, files: Record<string, string> = {}) =>
    readSchemas(await createApp({ ...files, [testRoute]: route(code) }, folder));
  const outputs = async (types: Record<string, string>, declarations?: string) =>
    readSchemas(await createApp(returning(types, declarations), folder));

  it("reads an app", async () => {
    const schemas = toJson(await readSchemas(await createApp(shop, folder)));
    // The same file for all versions.
    await expect(`${JSON.stringify(schemas, null, 2)}\n`).toMatchFileSnapshot("golden/shop.json");
  });

  it("reports errors in routes and in the files that they import", async () => {
    const root = await createApp(shop, folder);
    await addFiles(root, {
      "lib/unused.ts": "export const wrong: string = 1;\n",
      "lib/shop.ts": shop["lib/shop.ts"].replace("name: string;", "name: Missing;"),
      "app/api/events/route.ts": `${shop["app/api/events/route.ts"]}const text: string = 1;\nvoid text;\n`,
    });
    const { schemas, diagnostics } = await read(root);
    expect(schemas).toBeUndefined();
    expect(diagnostics.map(formatDiagnostic)).toEqual([
      "app/api/events/route.ts:8 TS2322: Type 'number' is not assignable to type 'string'.",
      "lib/shop.ts:3 TS2304: Cannot find name 'Missing'.",
    ]);
    expect(diagnostics[0]).toMatchObject({ severity: "error", code: "invalid-source" });
  });

  it("reports an import that does not exist", async () => {
    const { diagnostics } = await result(
      `import type { Post } from "@/lib/missing";
export const GET = defineHandler({ handler: function get(): Post { return null!; } });`,
    );
    expect(diagnostics.map(formatDiagnostic)).toEqual([
      expect.stringMatching(/^app\/api\/test\/route\.ts:6 TS2307: Cannot find module '@\/lib\/missing'/),
    ]);
  });

  it("ignores code that is only unused, and finds declarations for all files", async () => {
    const { diagnostics } = await result(
      `const unused = 1;
export const GET = defineHandler({ handler: function get(): Shared { return { a: declared }; } });`,
      {
        "lib/globals.ts": "declare global { interface Shared { a: string } }\nexport {};\n",
        "lib/env.d.ts": "declare const declared: string;\n",
      },
    );
    expect(diagnostics).toEqual([]);
  });

  it("reports a handler whose type is hidden", async () => {
    const { schemas, diagnostics } = await result(
      `export const GET: (request: any, context: any) => Promise<Response> = defineHandler({ handler: function get() {} });`,
    );
    expect(schemas).toBeUndefined();
    expect(diagnostics.map(formatDiagnostic)).toEqual([
      "app/api/test/route.ts:6 The type of GET does not tell what the handler receives and returns.",
    ]);
  });

  it("warns about types without a schema", async () => {
    const schemas = await outputs(
      {
        any: "{ a: any; b: { c: any[] }; d: any }",
        bigint: "{ a: bigint; b: bigint | string }",
        file: "{ a: File }",
        object: "{ a: object }",
        shared: "T.Loose[]",
      },
      "export interface Loose { value: any }",
    );
    expect(operation(schemas, "t.any.get").output).toEqual({
      type: "object",
      properties: { a: {}, b: { type: "object", properties: { c: { type: "array", items: {} } }, required: ["c"] }, d: {} },
      required: ["a", "b", "d"],
    });
    expect(operation(schemas, "t.bigint.get").output).toMatchObject({ properties: { a: {}, b: { type: "string" } } });
    expect(schemas.warnings).toEqual([
      'Loose value has the type "any", so the document accepts every value',
      't.any.get output.a has the type "any", so the document accepts every value',
      't.any.get output.b.c[] has the type "any", so the document accepts every value',
      't.any.get output.d has the type "any", so the document accepts every value',
      't.bigint.get output.a has the type "bigint", so the document accepts every value',
      't.bigint.get output.b can be a "bigint", which JSON cannot represent',
      't.file.get output.a has the type "File", so the document accepts every value',
      't.object.get output.a has the type "object", so the document accepts every value',
    ]);
  });

  it("warns about inputs whose schema does not tell the type", async () => {
    const schemas = await schemasOf(`
type Category = { name: string; children: Category[] };
const category: z.ZodType<Category> = z.lazy(() => z.object({ name: z.string(), children: z.array(category) }));
export const GET = defineHandler({
  query: z.object({ page: z.coerce.number(), limit: z.coerce.number<number>() }),
  handler: function list(): { raw: unknown } { return { raw: 1 }; },
});
export const POST = defineHandler({ body: z.object({ category }), handler: function create() {} });
`);
    expect(operation(schemas, "test.list").query.map(({ name, schema }) => [name, schema])).toEqual([
      ["limit", { type: "number" }],
      ["page", {}],
    ]);
    // A handler that returns `unknown` says it on purpose.
    expect(schemas.warnings).toEqual([
      'test.create body.category has the type "unknown", so the document accepts every value',
      'test.list query.page has the type "unknown", so the document accepts every value',
    ]);
  });

  it("does not take the types of an app for those of the platform", async () => {
    const schemas = await outputs(
      { get: "{ file: T.File; date: T.Date; map: T.Map }" },
      "export interface File { path: string }\nexport interface Date { day: number }\nexport type Map = { zoom: number };",
    );
    expect(schemas.warnings).toEqual([]);
    expect(operation(schemas, "t.get.get").output).toMatchObject({
      properties: { date: { $ref: "lib/types.ts#Date" }, file: { $ref: "lib/types.ts#File" }, map: { $ref: "lib/types.ts#Map" } },
    });
    expect(schemas.named.get("lib/types.ts#File")).toEqual({
      name: "File",
      folder: "lib",
      schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    });
  });

  it("ends for every kind of recursion", async () => {
    const schemas = await outputs(
      {
        array: "T.Nested",
        jsonify: "Jsonify<T.Tree>",
        mutual: "T.A",
        never: "T.Grow<string>",
        self: "T.Link",
        toJson: "T.Wrapper",
        tuple: "T.Pair",
        union: "{ a?: T.Expression }",
      },
      `export type Nested = Nested[];
export interface Tree { at: Date; children: Tree[] }
export interface A { b: B | null }
export interface B { a?: A }
export type Grow<T> = { value: T; next: Grow<T[]> };
export class Link { next?: this }
export class Wrapper { toJSON(): { inner: Wrapper[] } { return { inner: [] }; } }
export interface Pair { both: [string, Pair | null] }
export type Expression = string | { not: Expression } | Expression[];`,
    );
    expect(schemas.warnings).toEqual([expect.stringMatching(/contains ever larger versions of the type/)]);
    const { operations, named } = toJson(schemas);
    await expect(`${JSON.stringify(toJson(schemas), null, 2)}\n`).toMatchFileSnapshot("golden/recursion.json");
    // Every reference has a target.
    const references = JSON.stringify([operations, named]).matchAll(/"\$ref":"(.*?)"/g);
    for (const [, key] of references) expect(Object.keys(named)).toContain(key);
    expect(named["lib/types.ts#Nested"]!.schema).toEqual({ type: "array", items: { $ref: "lib/types.ts#Nested" } });
    expect(named["lib/types.ts#Expression"]!.schema).toEqual({
      anyOf: [
        { type: "array", items: { $ref: "lib/types.ts#Expression" } },
        { type: "object", properties: { not: { $ref: "lib/types.ts#Expression" } }, required: ["not"] },
        { type: "string" },
      ],
    });
  });

  it("names a recursive zod schema after its place", async () => {
    const schemas = await schemasOf(`
const category = z.object({ name: z.string(), get children() { return z.array(category); } });
export const POST = defineHandler({ body: category, handler: function create() {} });`);
    const reference = { $ref: "app/api/test/route.ts#TestCreateBodyChildren" };
    const schema = {
      type: "object",
      properties: { children: { type: "array", items: reference }, name: { type: "string" } },
      required: ["children", "name"],
    };
    expect(operation(schemas, "test.create").body).toEqual({ schema: reference, required: true });
    expect([...schemas.named]).toEqual([
      [reference.$ref, { name: "TestCreateBodyChildren", folder: "app/api/test", schema }],
    ]);
  });

  it("tells types with the same name apart", async () => {
    const app = {
      "lib/a.ts": "export interface Item { a: 1 }\nexport interface Box<T> { value: T }\n",
      "lib/b/index.ts": "export interface Item { b: 1 }\n",
      "lib/local.ts":
        "export function one() { type Item = { one: 1 }; return null! as Item; }\nexport function two() { type Item = { two: 1 }; return null! as Item; }\n",
    };
    const schemas = await schemasOf(
      `import type { Box, Item as A } from "@/lib/a";
import type { Item as B } from "@/lib/b";
import type { one, two } from "@/lib/local";
type Result = [Box<A>, Box<B>, ReturnType<typeof one>, ReturnType<typeof two>];
export const GET = defineHandler({ handler: function get(): Result { return null!; } });`,
      app,
    );
    expect([...schemas.named].map(([key, { name, folder }]) => [key, name, folder])).toEqual([
      ["lib/a.ts#Box<lib/a.ts#Item>", "BoxItem", "lib"],
      ["lib/a.ts#Box<lib/b/index.ts#Item>", "BoxItem", "lib"],
      ["lib/a.ts#Item", "Item", "lib"],
      ["lib/b/index.ts#Item", "Item", "lib/b"],
      ["lib/local.ts#Item", "Item", "lib"],
      ["lib/local.ts#Item~2", "Item", "lib"],
    ]);
  });

  it("tells which results can be missing", async () => {
    const { operations } = await schemasOf(`
declare const post: { title: string } | undefined;
export const GET = defineHandler({ handler: function find() { return post; } });
export const POST = defineHandler({ handler: function create() { return post!; } });
export const PUT = defineHandler({ handler: async function replace() { return post ?? null; } });
export const DELETE = defineHandler({ handler: async function remove() {} });
`);
    const optional = [...operations].map(([id, { output, outputOptional }]) => [id, output !== undefined, outputOptional]);
    expect(optional).toEqual([
      ["test.create", true, undefined],
      ["test.find", true, true],
      ["test.remove", false, undefined],
      ["test.replace", true, undefined],
    ]);
  });

  it("reads inputs of all shapes", async () => {
    const schemas = await schemasOf(`
export const GET = defineHandler({
  query: z.union([z.object({ id: z.string() }), z.object({ id: z.enum(["me"]), email: z.string() })]),
  handler: function either() {},
});
export const POST = defineHandler({
  query: z.object({ known: z.string() }).catchall(z.string()),
  body: z.unknown(),
  handler: function open() {},
});
export const PUT = defineHandler({
  body: z.string().brand<"Name">().nullable(),
  handler: function branded() {},
});
export const PATCH = defineHandler({
  body: z.object({ id: z.string().brand<"Id">(), when: z.iso.datetime(), count: z.coerce.number<string>() }).brand<"Input">().optional(),
  handler: function maybe() {},
});
export const DELETE = defineHandler({ body: z.any(), handler: function anything() {} });`);
    expect(operation(schemas, "test.either").query).toEqual([
      { name: "email", schema: { type: "string" }, required: false },
      { name: "id", schema: { type: "string" }, required: true },
    ]);
    expect(operation(schemas, "test.open")).toMatchObject({
      query: [{ name: "known", schema: { type: "string" }, required: true }],
      body: { schema: {}, required: false },
    });
    expect(operation(schemas, "test.branded").body).toEqual({ schema: { type: ["string", "null"] }, required: true });
    expect(operation(schemas, "test.maybe").body).toEqual({
      schema: {
        type: "object",
        properties: { count: { type: "string" }, id: { type: "string" }, when: { type: "string" } },
        required: ["count", "id", "when"],
      },
      required: false,
    });
    expect(operation(schemas, "test.anything").body).toEqual({ schema: {}, required: false });
    expect(schemas.warnings).toEqual([
      'test.anything body has the type "any", so the document accepts every value',
      'test.open body has the type "unknown", so the document accepts every value',
      "test.open query accepts names that are not listed in the schema, so they are missing in the document",
    ]);
  });

  it("describes handlers and fields with their comments", async () => {
    const schemas = await schemasOf(
      `import { imported } from "@/lib/handlers";
/** From the export. */
export const GET = defineHandler({ /** Not this one. */ handler: function fromExport() {} });
export const POST = defineHandler({ handler: imported });
/**
 * From another name.
 * @deprecated
 */
const named = defineHandler({
  body: z.object({
    /** With {@link imported}. */
    a: z.string().optional(),
    b: z.string(), // Not a JSDoc comment.
  }),
  handler: function other() {},
});
export { named as PUT };
export const DELETE = defineHandler({ handler: function none() {} });`,
      { "lib/handlers.ts": "/** From the function. */\nexport function imported() {}\n" },
    );
    const descriptions = [...schemas.operations].map(([id, { description }]) => [id, description]);
    expect(Object.fromEntries(descriptions)).toEqual({
      "test.fromExport": "From the export.",
      "test.imported": "From the function.",
      "test.none": undefined,
      "test.other": "From another name.",
    });
    expect(operation(schemas, "test.other").body!.schema.properties).toEqual({
      a: { type: "string", description: "With imported." },
      b: { type: "string" },
    });
  });

  it("warns if null cannot be told apart", async () => {
    const root = await createApp({ [testRoute]: route("export const GET = defineHandler({ handler: function get() {} });") }, folder);
    await configure(root, { strict: true, strictNullChecks: false });
    const { schemas, diagnostics } = await read(root);
    expect(diagnostics).toEqual([]);
    expect(schemas?.warnings.some((warning) => warning.includes('"strict"'))).toBe(true);
  });

  it("only reports an option of tsconfig.json that this version no longer has", async () => {
    const root = await createApp(shop, folder);
    await configure(root, { baseUrl: ".", incremental: true });
    const { diagnostics } = await read(root);
    const removed = "tsconfig.json:1 TS5102: Option 'baseUrl' has been removed. Please remove it from your configuration.";
    expect(diagnostics.map(formatDiagnostic)).toEqual(version.startsWith("7.") ? [removed] : []);
  });

  it("reads an app that is part of a composite project", async () => {
    const root = await createApp(shop, folder);
    await configure(root, { composite: true, incremental: true, tsBuildInfoFile: ".cache/tsbuildinfo" });
    expect((await read(root)).diagnostics).toEqual([]);
    expect(existsSync(join(root, ".cache"))).toBe(false);
  });

  it("uses another tsconfig.json, and reports one that does not exist", async () => {
    const root = await createApp(shop, folder);
    await writeFile(join(root, "tsconfig.build.json"), await readFile(join(root, "tsconfig.json"), "utf8"));
    await rm(join(root, "tsconfig.json"));
    expect((await read(root, "tsconfig.build.json")).diagnostics).toEqual([]);
    await expect(read(root)).rejects.toThrow("tsconfig.json");
    expect(children()).toEqual([]);
  });

  it("gives the same result regardless of the order of the routes", async () => {
    const root = await createApp(shop, folder);
    const { findRouteFiles, scanTs } = await import("../../../src/codegen/scan-ts");
    const { routes } = await scanTs(root, (await findRouteFiles(root)).ts);
    const [first, second] = [
      await readTypeScript({ root, routes }),
      await readTypeScript({ root, routes: [...routes].reverse() }),
    ];
    expect(JSON.stringify(toJson(second.schemas!))).toBe(JSON.stringify(toJson(first.schemas!)));
  });

  it("stops the compiler after a result, a type error, and an exception", async () => {
    const root = await createApp(shop, folder);
    const compiler = await openCompiler(root, [join(root, "app/api/events/route.ts")]);
    // Proves that a compiler which is not closed would be found.
    expect(children()).toHaveLength(version.startsWith("7.") ? 1 : 0);
    compiler.close();
    await read(root);
    expect(children()).toEqual([]);
    await edit(root, "lib/shop.ts", "name: string;", "name: Missing;");
    expect((await read(root)).diagnostics).toHaveLength(1);
    expect(children()).toEqual([]);
    await writeFile(join(root, "tsconfig.json"), "{ not json");
    await read(root).catch(() => {});
    expect(children()).toEqual([]);
  });
});

/** The running compilers that this process has started. */
function children(): string[] {
  const list = execFileSync("ps", ["-A", "-o", "ppid=,stat=,command="], { encoding: "utf8" });
  return list
    .split("\n")
    .filter((line) => new RegExp(`^\\s*${process.pid}\\s+[^Z]\\S*\\s.*typescript`).test(line));
}

for (const reason of skippedCompilers) it.skip(reason, () => {});

describe("the version of TypeScript", () => {
  const withVersion = async (version: string | undefined) => {
    const root = await createApp({ [testRoute]: route("export const GET = defineHandler({ handler: function get() {} });") });
    if (version) {
      await mkdir(join(root, "node_modules/typescript"));
      await writeFile(join(root, "node_modules/typescript/package.json"), JSON.stringify({ name: "typescript", version }));
    }
    return root;
  };

  it("names the minimum if it is missing or too old", async () => {
    // pnpm sets NODE_PATH for the commands that it starts, and TypeScript would be found there.
    vi.stubEnv("NODE_PATH", undefined);
    (Module as unknown as { _initPaths(): void })._initPaths();
    const missing = await withVersion(undefined);
    await expect(read(missing)).rejects.toThrow(
      `next-bridge: the types of TypeScript routes are read with TypeScript, which is not installed in ${missing}. Install TypeScript 5.9, 6.0, or 7.1 or later, then try again.`,
    );
    const old = await withVersion("5.8.3");
    await expect(read(old)).rejects.toThrow(
      `next-bridge: the types of TypeScript routes cannot be read with TypeScript 5.8.3, which is installed in ${old}. Install TypeScript 5.9, 6.0, or 7.1 or later.`,
    );
    const native = await withVersion("7.0.2");
    await expect(read(native)).rejects.toThrow(
      `next-bridge: the types of TypeScript routes cannot be read with TypeScript 7.0.2, which is installed in ${native}. Update it to 7.1 or later. It is the first version of TypeScript 7 with a stable API.`,
    );
  });

  it("does not matter for an app without routes in TypeScript", async () => {
    const root = await withVersion(undefined);
    expect(await readTypeScript({ root, routes: [] })).toEqual({
      schemas: { operations: new Map(), named: new Map(), warnings: [] },
      diagnostics: [],
    });
  });
});
