import { cp, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { generate } from "../../../src/codegen/index";
import type { RouteIR, ScanResult } from "../../../src/codegen/ir";
import { buildDocument } from "../../../src/codegen/openapi/document";
import { describeApp } from "../../../src/codegen/openapi/index";
import type { ApiSchemas, JsonSchema, NamedSchema, OperationSchemas } from "../../../src/codegen/openapi/types";
import { mapRoutePath } from "../../../src/codegen/validate";
import { edit, packageRoot, removeTemporaryFolders } from "../helpers";
import { problemsOf } from "./check-document";
import { compilers, configure, createApp, returning } from "./helpers";

vi.setConfig({ testTimeout: 120_000 });
afterAll(removeTemporaryFolders);

type Json = Record<string, any>;
type Handler = Partial<OperationSchemas> & { folder: string; name?: string; runtime?: "go" | "ts"; arrays?: string[] | "unknown" } & Partial<
    Pick<RouteIR, "method" | "kind">
  >;
type Options = { named?: Record<"go" | "ts", Record<string, NamedSchema>>; basePath?: string; trailingSlash?: boolean };

const string: JsonSchema = { type: "string" };
const noTypes = { go: {}, ts: {} };

function build(handlers: Handler[], { named = noTypes, basePath = "", trailingSlash = false }: Options = {}) {
  const schemas: Record<"go" | "ts", ApiSchemas> = {
    go: { operations: new Map(), named: new Map(Object.entries(named.go)), warnings: [] },
    ts: { operations: new Map(), named: new Map(Object.entries(named.ts)), warnings: [] },
  };
  const routes = handlers.map(({ folder, name = "run", runtime = "ts", method = "GET", kind = "json", arrays, ...schema }): RouteIR => {
    const file = `app/api/${folder}/route.${runtime}`;
    const input = schema.form ? "form" : schema.query ? "query" : "none";
    const route = { ...mapRoutePath(file), name, runtime, method, kind, input, body: !!schema.body, source: { file, line: 1 } } as const;
    schemas[runtime].operations.set([...route.namespace, name].join("."), { params: [], query: [], form: [], errors: [], ...schema });
    return runtime === "ts" ? { ...route, ts: { schemas: {}, ...(arrays && { arrays }) } } : { ...route, go: { request: { kind: "empty" }, response: { kind: "empty" }, errors: [] } };
  });
  const { document, warnings } = buildDocument({ routes, schemas, info: { title: "API", version: "0.0.0" }, basePath, trailingSlash });
  const { paths, components, servers } = document as Json;
  return { document, warnings, paths, components, servers, problems: problemsOf(document) };
}

/** The document with one operation at "/api/x". */
const one = (handler: Partial<Handler>, options?: Options) => {
  const result = build([{ folder: "x", ...handler }], options);
  expect(result.problems.filter((problem) => !/^(BuiltIn|Validation)Error is not used$/.test(problem))).toEqual([]);
  return Object.values<Json>(result.paths["/api/x"])[0]!;
};

describe("paths", () => {
  it("uses the names of folders, without groups and encoded like the client does", () => {
    const { paths, problems } = build([
      { folder: "(shop)/posts/[id]/tags/[tag-name]", params: [{ name: "id", schema: { type: "number" }, required: true, description: "The id." }] },
      { folder: "my files/{x}/ü" },
    ]);
    expect(problems).toEqual([]);
    expect(Object.keys(paths)).toEqual(["/api/my%20files/%7Bx%7D/%C3%BC", "/api/posts/{id}/tags/{tag-name}"]);
    expect(paths["/api/posts/{id}/tags/{tag-name}"].get.parameters).toEqual([
      { name: "id", in: "path", required: true, description: "The id.", schema: { type: "number" } },
      { name: "tag-name", in: "path", required: true, schema: string },
    ]);
  });

  it("writes a catch-all as text, and an optional one as two paths", () => {
    const slug = { name: "slug", schema: { type: "array", items: string }, required: false, description: "The page." };
    const { paths, problems } = build([
      { folder: "docs/[[...slug]]", name: "show", params: [slug] },
      { folder: "files/[...path]", name: "read" },
    ]);
    expect(problems).toEqual([]);
    expect(Object.keys(paths)).toEqual(["/api/docs", "/api/docs/{slug}", "/api/files/{path}"]);
    expect(paths["/api/docs"].get).toMatchObject({ operationId: "docs.show", tags: ["docs"] });
    expect(paths["/api/docs"].get.parameters).toBeUndefined();
    expect(paths["/api/docs/{slug}"].get).toMatchObject({ operationId: "docs.show.slug", tags: ["docs"] });
    const note = "One or more segments of the path, separated by slashes.";
    expect(paths["/api/docs/{slug}"].get.parameters).toEqual([
      { name: "slug", in: "path", required: true, description: `The page.\n\n${note}`, schema: string },
    ]);
    expect(paths["/api/files/{path}"].get).toMatchObject({ operationId: "files.read", parameters: [{ description: note, schema: string }] });
  });

  it("leaves out a catch-all that is the same path for OpenAPI, whatever the order", () => {
    const handlers = [
      { folder: "a/[[...all]]", name: "rest" },
      { folder: "a/[id]", name: "one" },
      { folder: "a/[id]", name: "remove", method: "DELETE" as const },
    ];
    const { paths, problems, warnings, document } = build(handlers);
    expect(problems).toEqual([]);
    expect(Object.keys(paths)).toEqual(["/api/a", "/api/a/{id}"]);
    expect(warnings).toEqual(["a.rest is not in the document as /api/a/{all}, because OpenAPI cannot tell it apart from /api/a/{id}"]);
    expect(JSON.stringify(build(handlers.toReversed()).document)).toBe(JSON.stringify(document));
  });

  it("uses basePath as the server, and follows trailingSlash", () => {
    expect(build([]).servers).toEqual([{ url: "/" }]);
    expect(build([], { basePath: "/docs" }).servers).toEqual([{ url: "/docs" }]);
    const { paths } = build([{ folder: "a/[id]" }, { folder: "feed.json" }, { folder: "v1.2/b" }], { trailingSlash: true });
    expect(Object.keys(paths)).toEqual(["/api/a/{id}/", "/api/feed.json", "/api/v1.2/b/"]);
  });

  it("has no tag for a route without a namespace", () => {
    const { paths, problems } = build([{ folder: "[id]" }]);
    expect(problems).toEqual([]);
    expect(paths["/api/{id}"].get).not.toHaveProperty("tags");
  });

  it("is valid without routes", () => {
    const { document, paths } = build([]);
    expect(paths).toEqual({});
    expect(document).toMatchObject({ openapi: "3.1.0", "x-generated-by": "next-go-bridge" });
  });
});

describe("operations", () => {
  it("sorts the fields of a query and of a form", () => {
    const fields = [
      { name: "tags", schema: { type: "array", items: string }, required: false },
      { name: "q", schema: string, required: true, description: "Words." },
    ];
    expect(one({ query: fields }).parameters).toEqual([
      { name: "q", in: "query", required: true, description: "Words.", schema: string },
      { name: "tags", in: "query", required: false, schema: { type: "array", items: string } },
    ]);
    const { requestBody } = one({ method: "POST", form: fields });
    expect(Object.keys(requestBody.content["multipart/form-data"].schema.properties)).toEqual(["q", "tags"]);
    expect(requestBody).toEqual({
      required: true,
      content: {
        "multipart/form-data": {
          schema: { type: "object", properties: { q: { ...string, description: "Words." }, tags: fields[0]!.schema }, required: ["q"] },
        },
      },
    });
    // The server reads no body as an empty form.
    expect(one({ method: "POST", form: [fields[0]!] }).requestBody.required).toBe(false);
  });

  it.each([[["tags", "open"]], ["unknown" as const]])("does not require a list of a query or form with arrays: %j", (arrays) => {
    // The server reads a missing one as an empty list, if the schema needs it.
    const list = { type: "array", items: string };
    const field = (name: string, schema: JsonSchema) => ({ name, schema, required: true });
    const fields = [field("q", string), field("tags", list), field("open", { anyOf: [list, string] })];
    const required = one({ query: fields, arrays }).parameters.filter((parameter: Json) => parameter.required);
    expect(required.map(({ name }: Json) => name)).toEqual(["q"]);
    const { schema } = one({ method: "POST", form: fields, arrays }).requestBody.content["multipart/form-data"];
    expect(schema.required).toEqual(["q"]);
  });

  it("describes the body", () => {
    const body = { schema: string, required: false };
    expect(one({ method: "PUT", body, description: "Saves it." })).toMatchObject({
      description: "Saves it.",
      requestBody: { required: false, content: { "application/json": { schema: string } } },
    });
  });

  it("describes what a handler of each kind sends", () => {
    const success = (handler: Partial<Handler>) => {
      const { default: _, ...responses } = one(handler).responses;
      return Object.fromEntries(Object.entries<Json>(responses).map(([status, { content }]) => [status, content]));
    };
    const json = { "application/json": { schema: string } };
    expect(success({ output: string })).toEqual({ "2XX": json });
    expect(success({ output: string, outputOptional: true })).toEqual({ "2XX": json, "204": undefined });
    expect(success({})).toEqual({ "204": undefined });
    expect(success({ kind: "stream", output: string })).toEqual({ "2XX": { "text/event-stream": { schema: string } } });
    expect(success({ kind: "file" })).toEqual({
      "2XX": { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
    });
  });

  it("lists every domain error once, sorted, behind the built-in errors", () => {
    expect(one({}).responses.default).toEqual({ $ref: "#/components/responses/Error" });
    const errors = [{ code: "B", data: string }, { code: "A" }, { code: "B" }, { code: "B", data: string }];
    const { schema } = one({ errors }).responses.default.content["application/json"];
    const error = (code: string, data?: JsonSchema) => ({
      type: "object",
      properties: { code: { type: "string", const: code }, ...(data && { data }), message: string },
      required: data ? ["code", "data", "message"] : ["code", "message"],
    });
    expect(schema.anyOf.slice(0, 2)).toEqual(["BuiltInError", "ValidationError"].map((name) => ({ $ref: `#/components/schemas/${name}` })));
    expect(schema.anyOf.slice(2)).toHaveLength(3);
    expect(schema.anyOf.slice(2)).toEqual(expect.arrayContaining([error("A"), error("B"), error("B", string)]));
    expect(schema.anyOf[2]).toEqual(error("A"));
  });

  it("knows all codes of the SDK", async () => {
    const { components } = build([]);
    const listed = [...components.schemas.BuiltInError.properties.code.enum, components.schemas.ValidationError.properties.code.const];
    // Every call in errors.ts that defines a built-in error, and the one that has no definition.
    const source = await readFile(join(packageRoot, "src/server/errors.ts"), "utf8");
    const codes = [...source.matchAll(/^export const Err[^;]*?defineError[^;]*?\("([A-Z_]+)"/gm)].map(([, code]) => code);
    expect(codes).toHaveLength(10);
    expect(listed.sort()).toEqual([...codes, "INTERNAL_SERVER_ERROR"].sort());
  });
});

describe("named schemas", () => {
  const type = (name: string, folder: string, schema: JsonSchema = string, more: Partial<NamedSchema> = {}) => ({ name, folder, schema, ...more });
  const all = (keys: string[]) => ({ type: "array", prefixItems: keys.map(($ref) => ({ $ref })) });
  const namesOf = (named: Options["named"] & object) => {
    const { paths, components, problems, document } = build(
      [
        { folder: "go", runtime: "go", output: all(Object.keys(named.go)) },
        { folder: "ts", output: all(Object.keys(named.ts)) },
      ],
      { named },
    );
    expect(problems.filter((problem) => !problem.startsWith("ValidationError"))).toEqual([]);
    const used = (path: string) =>
      paths[path].get.responses["2XX"].content["application/json"].schema.prefixItems.map(({ $ref }: Json) => $ref.split("/").at(-1));
    return { go: used("/api/go"), ts: used("/api/ts"), schemas: components.schemas, document };
  };

  it("tells apart types of Go, TypeScript, and the SDK", () => {
    const { go, ts } = namesOf({
      go: { "m/shop.Post": type("Post", "m/shop"), "m/shop.Only": type("Only", "m/shop") },
      ts: { "lib/blog.ts#Post": type("Post", "lib"), "lib/x.ts#ValidationError": type("ValidationError", "lib"), "x.ts#Small": type("small", "") },
    });
    expect(go).toEqual(["ShopPost", "Only"]);
    expect(ts).toEqual(["LibPost", "LibValidationError", "Small"]);
  });

  it("tells apart types with the same name in one folder", () => {
    const { ts, schemas } = namesOf({
      go: {},
      ts: {
        "lib/a.ts#Page<lib/a.ts#Item>": type("PageItem", "lib", { type: "number" }),
        "lib/a.ts#Page<lib/b.ts#Item>": type("PageItem", "lib", { type: "boolean" }),
      },
    });
    expect(ts).toEqual(["LibPageItem", "LibPageItem2"]);
    expect([schemas.LibPageItem, schemas.LibPageItem2]).toEqual([{ type: "number" }, { type: "boolean" }]);
  });

  it("calls the version for requests Input, and gives both versions the same prefix", () => {
    const go = {
      "a.Item (request)": type("Item", "m/a", string, { direction: "request" }),
      "a.Item (response)": type("Item", "m/a", string, { direction: "response" }),
      "b.ItemInput": type("ItemInput", "m/b"),
    };
    expect(namesOf({ go, ts: {} }).go).toEqual(["AItemInput", "AItem", "BItemInput"]);
  });

  it("only writes names that OpenAPI allows", () => {
    const names = ["Größe", "$", "$post", "商品", "人名", "2D"];
    const ts = Object.fromEntries(names.map((name) => [`../x/node_modules/@a/b/${name}`, type(name, "../x/node_modules/@a/b")]));
    const result = namesOf({ go: {}, ts }).ts;
    expect(result[0]).toBe("Gro_e");
    expect(result).toHaveLength(new Set(result).size);
    expect(result).toContain("Post");
    expect(result).toContain("Type");
    expect(result).toContain("_2D");
  });

  it("changes references only where a schema is, and not the schemas themselves", () => {
    const ref = { $ref: "x.ts#A", description: "Kept." };
    const schema = {
      type: "object",
      properties: { $ref: string, a: ref, enum: { type: "array", items: ref } },
      additionalProperties: { anyOf: [ref, { type: "null" }] },
      required: ["$ref"],
    };
    const before = structuredClone(schema);
    const { output } = { output: schema };
    const target = { $ref: "#/components/schemas/A", description: "Kept." };
    const { paths } = build([{ folder: "x", output }], { named: { go: {}, ts: { "x.ts#A": type("A", "", schema) } } });
    const written = paths["/api/x"].get.responses["2XX"].content["application/json"].schema;
    expect(written).toEqual({
      ...schema,
      properties: { $ref: string, a: target, enum: { type: "array", items: target } },
      additionalProperties: { anyOf: [target, { type: "null" }] },
    });
    expect(schema).toEqual(before);
  });

  it("does not depend on the order of routes and types", () => {
    const ts = {
      "lib/a.ts#A": type("A", "lib", { $ref: "lib/b.ts#A" }),
      "lib/b.ts#A": type("A", "lib"),
    };
    const handlers: Handler[] = [
      { folder: "b", output: { $ref: "lib/a.ts#A" } },
      { folder: "a", output: { $ref: "lib/b.ts#A" }, method: "POST" },
      { folder: "a", name: "get", output: { $ref: "lib/b.ts#A" } },
    ];
    const text = JSON.stringify(build(handlers, { named: { go: {}, ts } }).document);
    const reversed = Object.fromEntries(Object.entries(ts).reverse()) as typeof ts;
    expect(JSON.stringify(build(handlers.toReversed(), { named: { go: {}, ts: reversed } }).document)).toBe(text);
  });
});

describe.each(compilers)("describeApp with TypeScript $version", ({ folder, version }) => {
  it("describes the demo", async () => {
    const root = await createApp({}, folder);
    const demo = join(packageRoot, "../../examples/demo");
    for (const name of ["app", "lib", "internal", "data", "go.mod", "go.sum", "package.json"]) {
      await cp(join(demo, name), join(root, name), { recursive: true });
    }
    await edit(root, "go.mod", "../../packages/next-bridge/go", join(packageRoot, "go"));
    // For a page with `declare global`, which is part of the program.
    await configure(root, { jsx: "react-jsx" });
    await symlink(join(packageRoot, "node_modules/@tanstack"), join(root, "node_modules/@tanstack"));

    const scans = new Map<string, ScanResult>();
    const { diagnostics } = await generate({ root, scans });
    expect(diagnostics.filter(({ severity }) => severity === "error")).toEqual([]);
    const result = await describeApp({ root, scans: scans.values(), basePath: "", trailingSlash: false });
    expect(result.diagnostics).toEqual([]);
    expect(problemsOf(result.document!)).toEqual([]);
    // The same file for all versions.
    await expect(`${JSON.stringify(result.document, null, 2)}\n`).toMatchFileSnapshot("golden/demo.json");
  });

  it(`uses package.json, and reports errors in types (${version})`, async () => {
    const root = await createApp(returning({ a: "T.Post | null" }, "export type Post = { id: string };"), folder);
    const run = async () => {
      const scans = new Map<string, ScanResult>();
      await generate({ root, scans });
      return describeApp({ root, scans: scans.values(), basePath: "", trailingSlash: false });
    };
    expect((await run()).document!.info).toEqual({ title: "API", version: "0.0.0" });
    await writeFile(join(root, "package.json"), `{ "name": "shop", "version": "1.2.3" }`);
    expect((await run()).document!.info).toEqual({ title: "shop", version: "1.2.3" });
    await edit(root, "app/api/t/a/route.ts", "T.Post", "T.Missing");
    const { document, diagnostics } = await run();
    expect(document).toBeUndefined();
    expect(diagnostics).toMatchObject([{ severity: "error", file: "app/api/t/a/route.ts" }]);
  });
});
