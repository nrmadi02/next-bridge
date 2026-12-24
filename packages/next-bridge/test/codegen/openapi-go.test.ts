import { execFile } from "node:child_process";
import { cp, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generate } from "../../src/codegen/index";
import type { InputField, RouteIR, ScanResult, TypeDef, TypeRef, ValidateRule } from "../../src/codegen/ir";
import { goSchemas } from "../../src/codegen/openapi/go-schemas";
import type { ApiSchemas, JsonSchema } from "../../src/codegen/openapi/types";
import { copyApp, edit, loadScan, packageRoot, removeTemporaryFolders, temporaryFolder } from "./helpers";

afterAll(removeTemporaryFolders);

// ---------------------------------------------------------------------------
// Types and rules
// ---------------------------------------------------------------------------

const always = { optional: false, nullable: false };
const string: TypeRef = { kind: "string" };
const int: TypeRef = { kind: "integer", format: "int" };
const uint8: TypeRef = { kind: "integer", format: "uint8" };
const float: TypeRef = { kind: "float", format: "float64" };
const list = (items: TypeRef, length?: number): TypeRef => ({ kind: "array", items, ...(length !== undefined && { length }) });
const map = (values: TypeRef): TypeRef => ({ kind: "map", values });
const pointerTo = (type: TypeRef): TypeRef => ({ kind: "nullable", type });
const ref = (id: string): TypeRef => ({ kind: "ref", id });

/** Parses a tag like the scanner. */
const parse = (tag: string): ValidateRule[] =>
  tag === ""
    ? []
    : tag.split(",").map((part) => {
        const rules = part.split("|").map((text) => {
          const [, rule = "", param] = /^([^=]*)(?:=([^]*))?$/.exec(text)!;
          return { rule, ...(param !== undefined && { param }) };
        });
        return rules.length > 1 ? { anyOf: rules } : rules[0]!;
      });

type Field = InputField & { response: InputField["request"] };
const field = (name: string, type: TypeRef, tag = "", more: Partial<Field> = {}): Field => ({
  ...{ name, type, pointer: false, request: always, response: always, validate: parse(tag), ...more },
});
const struct = (...fields: Field[]): TypeRef => ({ kind: "struct", fields });
const pointer: Partial<Field> = {
  pointer: true,
  request: { optional: true, nullable: true },
  response: { optional: false, nullable: true },
};

type Shape = { path?: Field[]; query?: Field[]; form?: Field[]; body?: Field; response?: TypeRef; errors?: { code: string; data: TypeRef }[] };

function route(name: string, { path = [], query = [], form = [], body, response = { kind: "empty" }, errors = [] }: Shape): RouteIR {
  const source = { file: "app/api/x/route.go", line: 1 };
  return {
    ...{ runtime: "go", kind: "json", method: "POST", path: "/api/x", namespace: ["x"], name, params: [], input: "none" },
    ...{ body: body !== undefined, source },
    go: {
      request: { kind: "request", path, query, form, body: body ?? null },
      response,
      errors: errors.map((error) => ({ ...error, status: 409, source })),
    },
  };
}

const define = (types: Record<string, TypeRef>): Record<string, TypeDef> =>
  Object.fromEntries(Object.entries(types).map(([id, type]) => [id, { name: id.replace(/.*\./, ""), package: "p", type }]));

/** The schemas of one operation, and all named ones by their key. */
function describeOne(shape: Shape, types: Record<string, TypeRef> = {}) {
  const result = goSchemas({ routes: [route("send", shape)], types: define(types) });
  return { ...result.operations.get("x.send")!, named: Object.fromEntries(result.named), warnings: result.warnings };
}
const bodyOf = (type: TypeRef, tag = "", more: Partial<Field> = {}, types: Record<string, TypeRef> = {}) =>
  describeOne({ body: field("body", type, tag, more) }, types).body!.schema;

describe("types", () => {
  it.each<[string, TypeRef, JsonSchema]>([
    ["string", string, { type: "string" }],
    ["boolean", { kind: "boolean" }, { type: "boolean" }],
    ["int", int, { type: "integer", format: "int64" }],
    ["int8", { kind: "integer", format: "int8" }, { type: "integer", minimum: -128, maximum: 127 }],
    ["int16", { kind: "integer", format: "int16" }, { type: "integer", minimum: -32768, maximum: 32767 }],
    ["int32", { kind: "integer", format: "int32" }, { type: "integer", format: "int32", minimum: -(2 ** 31), maximum: 2 ** 31 - 1 }],
    ["int64", { kind: "integer", format: "int64" }, { type: "integer", format: "int64" }],
    ["uint", { kind: "integer", format: "uint" }, { type: "integer", format: "uint64", minimum: 0 }],
    ["uint8", uint8, { type: "integer", minimum: 0, maximum: 255 }],
    ["uint16", { kind: "integer", format: "uint16" }, { type: "integer", minimum: 0, maximum: 65535 }],
    ["uint32", { kind: "integer", format: "uint32" }, { type: "integer", minimum: 0, maximum: 2 ** 32 - 1 }],
    ["uint64", { kind: "integer", format: "uint64" }, { type: "integer", format: "uint64", minimum: 0 }],
    ["float32", { kind: "float", format: "float32" }, { type: "number", format: "float" }],
    ["float64", float, { type: "number", format: "double" }],
    ["time", { kind: "time" }, { type: "string", format: "date-time" }],
    ["bytes", { kind: "bytes" }, { type: "string", contentEncoding: "base64" }],
    ["text", { kind: "text" }, { type: "string" }],
    ["unknown", { kind: "unknown" }, {}],
    ["slice", list(string), { type: "array", items: { type: "string" } }],
    ["array", list(string, 2), { type: "array", items: { type: "string" }, minItems: 2, maxItems: 2 }],
    ["map", map(string), { type: "object", additionalProperties: { type: "string" } }],
    ["list of pointers", list(pointerTo(string)), { type: "array", items: { type: ["string", "null"] } }],
    ["pointer to a pointer", pointerTo(pointerTo(string)), { type: ["string", "null"] }],
    ["empty struct", struct(), { type: "object", properties: {} }],
  ])("%s is the same in both directions", (_, type, schema) => {
    const { body, output, warnings } = describeOne({ body: field("body", type), response: type });
    expect([body, output, warnings]).toEqual([{ schema, required: true }, schema, []]);
  });

  it("describes json.Number, which also accepts a string", () => {
    const type: TypeRef = { kind: "float", format: "json.Number" };
    const { body, output } = describeOne({ body: field("body", type, "min=1", pointer), response: type });
    expect([body, output]).toEqual([{ schema: { type: ["number", "string", "null"] }, required: false }, { type: "number" }]);
  });

  it("separates what can be missing from what can be null", () => {
    const type = struct(
      field("b", string),
      field("a", ref("p.A"), "", pointer),
      field("omitted", string, "", { ...pointer, response: { optional: true, nullable: false } }),
      field("any", { kind: "unknown" }, "", pointer),
    );
    const { body, output } = describeOne({ body: field("body", type), response: type }, { "p.A": struct() });
    const properties = (omitted: JsonSchema) => ({
      a: { anyOf: [{ $ref: "p.A" }, { type: "null" }] },
      any: {},
      b: { type: "string" },
      omitted,
    });
    expect(body!.schema).toEqual({ type: "object", properties: properties({ type: ["string", "null"] }), required: ["b"] });
    expect(output).toEqual({ type: "object", properties: properties({ type: "string" }), required: ["a", "any", "b"] });
    expect(Object.keys(output!.properties as object)).toEqual(["a", "any", "b", "omitted"]);
  });

  it("describes a quoted value as a string without rules", () => {
    const quoted: Partial<Field> = { quoted: true };
    expect(bodyOf(int, "min=-3,oneof=1 2", quoted)).toEqual({ type: "string" });
    expect(bodyOf({ kind: "enum", values: ["a"] }, "oneof=a", quoted)).toEqual({ type: "string" });
    expect(bodyOf({ kind: "boolean" }, "", { ...quoted, ...pointer })).toEqual({ type: ["string", "null"] });
  });

  it("restricts a string in a request only with oneof, and in a response also with the constants of its type", () => {
    const types = { "p.Level": { kind: "enum", values: ["low", "high"] } as TypeRef };
    const { body, output, named } = describeOne({ body: field("body", ref("p.Level")), response: ref("p.Level") }, types);
    expect([body!.schema, output]).toEqual([{ $ref: "p.Level (request)" }, { $ref: "p.Level (response)" }]);
    expect(named).toEqual({
      "p.Level (request)": { name: "Level", folder: "p", direction: "request", schema: { type: "string" } },
      "p.Level (response)": { name: "Level", folder: "p", direction: "response", schema: { type: "string", enum: ["low", "high"] } },
    });
    const oneof: TypeRef = { kind: "enum", values: ["a", "b"] };
    expect(bodyOf(oneof, "oneof=a b")).toEqual({ type: "string", enum: ["a", "b"] });
    expect(bodyOf(oneof, "omitempty,oneof=a b", pointer)).toEqual({
      anyOf: [{ type: "string", enum: ["a", "b"] }, { type: "null" }],
    });
  });

  it("allows an empty string in a response if the tag does", () => {
    const type: TypeRef = { kind: "enum", values: ["a"] };
    const response = (tag: string, more: Partial<Field> = {}) =>
      (describeOne({ response: struct(field("x", type, tag, more)) }).output!.properties as Record<string, unknown>).x;
    expect(response("oneof=a")).toEqual({ type: "string", enum: ["a"] });
    expect(response("omitempty,oneof=a")).toEqual({ type: "string" });
    expect(response("omitempty,oneof=a", { response: { optional: true, nullable: false } })).toEqual({ type: "string", enum: ["a"] });
  });
});

describe("rules", () => {
  it.each<[TypeRef, string, JsonSchema]>([
    // Texts
    [string, "min=3,max=5", { minLength: 3, maxLength: 5 }],
    [string, "gte=3,lte=5", { minLength: 3, maxLength: 5 }],
    [string, "gt=3,lt=5", { minLength: 4, maxLength: 4 }],
    [string, "len=3", { minLength: 3, maxLength: 3 }],
    [string, "min=1,min=3,min=2,max=9,max=4", { minLength: 3, maxLength: 4 }],
    [string, "min=-3", {}],
    [string, "min=0", {}],
    [string, "max=-1", {}],
    [string, "lt=0", {}],
    [string, "uuid", { format: "uuid" }],
    [string, "email", { format: "email" }],
    [string, "oneof=a 'b c'", { enum: ["a", "b c"] }],
    [string, "required,alpha,min=1", { minLength: 1 }],
    [string, "uuid4,url,eq=1,min=010", {}],
    [string, "len=0|min=3,max=9", { maxLength: 9 }],
    [string, "omitempty,min=3,uuid", {}],
    [string, "max=3,omitempty,min=1", { maxLength: 3 }],
    [string, "omitzero,min=3", {}],
    [string, "omitnil,min=3", { minLength: 3 }],
    [string, "-", {}],
    // Numbers
    [int, "min=-3,max=5", { minimum: -3, maximum: 5 }],
    [int, "gt=3,lt=5", { minimum: 4, maximum: 4 }],
    [int, "len=3", { minimum: 3, maximum: 3 }],
    [int, "oneof=1 -2 03", { enum: [1, -2] }],
    [int, "oneof=1 9007199254740993", {}],
    [int, "oneof=01", {}],
    [int, "min=9007199254740993", {}],
    [int, "max=9007199254740991", { maximum: Number.MAX_SAFE_INTEGER }],
    [int, "min=0x10", {}],
    [int, "omitempty,min=3", {}],
    [int, "uuid,email", {}],
    [uint8, "min=3,max=300", { minimum: 3, maximum: 255 }],
    [float, "min=0.5,max=1e3", { minimum: 0.5, maximum: 1000 }],
    [float, "gt=0,lt=1", { exclusiveMinimum: 0, exclusiveMaximum: 1 }],
    [float, "oneof=1 2", {}],
    [{ kind: "float", format: "float32" }, "min=1", {}],
    [{ kind: "boolean" }, "min=1", {}],
    // Without rules for their content
    [{ kind: "time" }, "min=1", {}],
    [{ kind: "bytes" }, "min=1", {}],
    [{ kind: "text" }, "min=1", {}],
    [{ kind: "unknown" }, "min=1", {}],
    // Lists and maps
    [list(string), "min=1,max=2", { minItems: 1, maxItems: 2 }],
    [list(string), "omitempty,min=1", { minItems: 1 }],
    [list(string, 2), "omitempty,min=3", {}],
    [map(string), "gt=1,len=3", { minProperties: 3, maxProperties: 3 }],
  ])("%j with %s", (type, tag, keywords) => {
    const { format = keywords.format, ...rest } = bodyOf(type);
    const base = format === undefined ? rest : { format, ...rest };
    expect(bodyOf(type, tag)).toEqual({ ...base, ...keywords });
  });

  it.each<[TypeRef, string, JsonSchema]>([
    [list(string), "dive,min=3", { minLength: 3 }],
    [list(string), "min=3", {}],
    [list(string), "omitempty,unique,dive,min=3", { minLength: 3 }],
    [list(string), "dive,omitempty,min=3", {}],
    [list(pointerTo(string)), "dive,omitempty,min=3", { type: ["string", "null"], minLength: 3 }],
    [list(string, 2), "dive,min=3", { minLength: 3 }],
    [list(string, 2), "omitempty,dive,min=3", {}],
    [map(string), "dive,min=3", { minLength: 3 }],
    [map(string), "dive,keys,min=2,endkeys,min=3", { minLength: 3 }],
    [map(string), "dive,keys,min=2,endkeys", {}],
  ])("gives the elements of %j with %s the rules behind dive", (type, tag, keywords) => {
    const schema = bodyOf(type, tag);
    expect(schema.items ?? schema.additionalProperties).toEqual({ type: "string", ...keywords });
  });

  it("does not run the rules of a field that depends on an embedded struct", () => {
    const types = { "p.A": struct(field("name", string, "min=3")) };
    const { body, named } = describeOne(
      { body: field("body", struct(field("a", ref("p.A"), "", { conditional: true }), field("b", string, "min=1", { conditional: true }))) },
      types,
    );
    expect(body!.schema.properties).toEqual({ a: { $ref: "p.A" }, b: { type: "string" } });
    expect(named["p.A"]!.schema.properties).toEqual({ name: { type: "string" } });
  });

  it("puts the rules of a field with a named type in the field", () => {
    const types: Record<string, TypeRef> = { "p.Age": int, "p.Ages": list(ref("p.Age")), "p.Deep": list(ref("p.Deep")) };
    expect(bodyOf(ref("p.Age"), "", {}, types)).toEqual({ $ref: "p.Age" });
    expect(bodyOf(ref("p.Age"), "min=18", {}, types)).toEqual({ type: "integer", format: "int64", minimum: 18 });
    expect(bodyOf(ref("p.Ages"), "max=2,dive,min=18", {}, types)).toEqual({
      ...{ type: "array", maxItems: 2, items: { type: "integer", format: "int64", minimum: 18 } },
    });
    expect(bodyOf(ref("p.Deep"), "dive,max=2", {}, types)).toEqual({
      ...{ type: "array", items: { type: "array", maxItems: 2, items: { $ref: "p.Deep" } } },
    });
  });

  describe("inside a named struct", () => {
    const strict = { type: "string", minLength: 3 };
    const nameOf = (type: TypeRef, tag: string, more: Partial<Field> = {}, others: Field[] = []) => {
      const types = { "p.Name": struct(field("name", string, "min=3")), "p.Outer": struct(field("inner", ref("p.Name"))) };
      const { named } = describeOne({ body: field("body", struct(field("x", type, tag, more), ...others)) }, types);
      return (named["p.Name"]!.schema.properties as Record<string, unknown>).name;
    };
    const name = ref("p.Name");

    it.each<[TypeRef, string, Partial<Field>?]>([
      [name, ""],
      [name, "required"],
      [name, "omitempty", pointer],
      [name, "omitnil"],
      [list(name), "dive"],
      [list(name), "omitempty,min=1,dive"],
      [list(list(name)), "dive,dive"],
      [map(name), "dive,keys,min=1,endkeys"],
      [map(pointerTo(name)), "dive,keys,min=1,endkeys"],
      [ref("p.Outer"), ""],
    ])("they run for %j with %s", (type, tag, more) => {
      expect(nameOf(type, tag, more)).toEqual(strict);
    });

    it.each<[TypeRef, string]>([
      [name, "omitempty"],
      [name, "structonly"],
      [name, "-"],
      [list(name), ""],
      [list(list(name)), "dive"],
      [list(name), "dive,omitempty"],
      [list(name, 2), "omitempty,dive"],
      [map(pointerTo(pointerTo(name))), "dive,keys,min=1,endkeys"],
      [ref("p.Outer"), "omitempty"],
    ])("they may not run for %j with %s", (type, tag) => {
      expect(nameOf(type, tag)).toEqual({ type: "string" });
      // One place is enough, because all of them share the schema.
      expect(nameOf(type, tag, {}, [field("strict", name)])).toEqual({ type: "string" });
    });
  });
});

describe("operations", () => {
  it("lists the parameters, the fields of a form, and the errors", () => {
    const upload: TypeRef = { kind: "upload" };
    const optional = { optional: true, nullable: false };
    const file = { type: "string", format: "binary" };
    const { params, query, form, body, output, errors } = describeOne({
      path: [field("id", string, "uuid", { description: "The id." }), field("rest", list(string), "", { request: optional })],
      query: [
        field("page", int, "min=1", { ...pointer, request: optional }),
        field("tags", list(string), "min=1"),
        field("skip", list(string), "omitempty,min=1,dive,min=2", { request: optional }),
      ],
      form: [
        field("file", upload, "required", { pointer: true }),
        field("files", list(upload), "max=5"),
        field("maybe", upload, "", { pointer: true, request: optional }),
      ],
      errors: [{ code: "GONE", data: { kind: "empty" } }, { code: "LIMIT", data: struct(field("limit", uint8, "max=5")) }],
    });
    expect(params).toEqual([
      { name: "id", schema: { type: "string", format: "uuid" }, required: true, description: "The id." },
      { name: "rest", schema: { type: "array", items: { type: "string" } }, required: false },
    ]);
    // An empty list is not sent, so the server cannot tell it from a missing one.
    expect(query).toEqual([
      { name: "page", schema: { type: "integer", format: "int64", minimum: 1 }, required: false },
      { name: "tags", schema: { type: "array", items: { type: "string" }, minItems: 1 }, required: false },
      { name: "skip", schema: { type: "array", items: { type: "string", minLength: 2 } }, required: false },
    ]);
    expect(form).toEqual([
      { name: "file", schema: file, required: true },
      { name: "files", schema: { type: "array", items: file, maxItems: 5 }, required: false },
      { name: "maybe", schema: file, required: false },
    ]);
    expect([body, output]).toEqual([undefined, undefined]);
    const data = { type: "object", properties: { limit: { type: "integer", minimum: 0, maximum: 255 } }, required: ["limit"] };
    expect(errors).toEqual([{ code: "GONE" }, { code: "LIMIT", data }]);
  });

  it("has no content for a file or without input", () => {
    const get = route("get", { response: { kind: "file" } });
    get.go!.request = { kind: "empty" };
    const { operations } = goSchemas({ routes: [{ ...get, description: "get sends a file." }], types: {} });
    expect([...operations]).toEqual([["x.get", { description: "get sends a file.", params: [], query: [], form: [], errors: [] }]]);
  });

  it("puts descriptions next to references", () => {
    const type = struct(field("a", ref("p.A"), "", { description: "An A." }), field("b", ref("p.A"), "", { ...pointer, description: "Or not." }));
    const { body, named } = describeOne({ body: field("body", type, "", { description: "What to save." }) }, { "p.A": struct() });
    expect(body!.schema).toMatchObject({
      description: "What to save.",
      properties: {
        a: { $ref: "p.A", description: "An A." },
        b: { anyOf: [{ $ref: "p.A" }, { type: "null" }], description: "Or not." },
      },
    });
    expect(named["p.A"]!.schema).toEqual({ type: "object", properties: {} });
  });

  it("splits a type only if it differs, also through a type in it, and only if both versions are used", () => {
    const types = {
      "p.Leaf": struct(field("x", string, "", pointer)),
      "p.Tree": struct(field("leaf", ref("p.Leaf")), field("children", list(ref("p.Tree")))),
      "p.Same": struct(field("x", string)),
    };
    const both = struct(field("tree", ref("p.Tree")), field("same", ref("p.Same")));
    const { body, output, named } = describeOne({ body: field("body", both), response: both }, types);
    const keys = ["p.Leaf (request)", "p.Leaf (response)", "p.Same", "p.Tree (request)", "p.Tree (response)"];
    expect(Object.keys(named)).toEqual(keys);
    expect(body!.schema.properties).toEqual({ same: { $ref: "p.Same" }, tree: { $ref: "p.Tree (request)" } });
    expect(output!.properties).toEqual({ same: { $ref: "p.Same" }, tree: { $ref: "p.Tree (response)" } });
    expect(named["p.Tree (response)"]!.schema.properties).toEqual({
      children: { type: "array", items: { $ref: "p.Tree (response)" } },
      leaf: { $ref: "p.Leaf (response)" },
    });
    expect(Object.keys(describeOne({ body: field("body", both) }, types).named)).toEqual(["p.Leaf", "p.Same", "p.Tree"]);
  });

  it("names the instances of a generic type like types.d.ts", () => {
    const page = (id: string, ...typeArgs: TypeRef[]): [string, TypeDef] => [id, { name: "Page", package: "p", typeArgs, type: struct() }];
    const types = Object.fromEntries([
      page("p.Page[string]", string),
      page("p.Page[[]*p.Page[string]]", list(pointerTo(ref("p.Page[string]")))),
    ]);
    const response = struct(...Object.keys(types).map((id, i) => field(String(i), ref(id))));
    const { named } = goSchemas({ routes: [route("send", { response })], types });
    expect([...named.values()].map(({ name }) => name).sort()).toEqual(["PagePageStringOrNullArray", "PageString"]);
  });

  it("does not depend on the order of the routes and types", () => {
    const types = define({ "p.Name": struct(field("name", string, "min=3")), "p.Other": struct(field("name", ref("p.Name"))) });
    const routes = [
      route("a", { body: field("body", list(ref("p.Other"))) }),
      route("b", { body: field("body", ref("p.Name")), response: ref("p.Other") }),
    ];
    const text = ({ operations, named }: ApiSchemas) => JSON.stringify([[...operations], [...named]]);
    const reversed = Object.fromEntries(Object.entries(types).reverse());
    expect(text(goSchemas({ routes: routes.toReversed(), types: reversed }))).toBe(text(goSchemas({ routes, types })));
  });

  it("describes the type table", async () => {
    const { operations, named } = goSchemas(await loadScan("type-table.go"));
    const text = JSON.stringify({ operations: Object.fromEntries(operations), named: Object.fromEntries(named) }, null, 2);
    await expect(`${text}\n`).toMatchFileSnapshot("golden/openapi-type-table.go.txt");
  });
});

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

it("describes operations and fields with Go comments, which never reach the generated files", { timeout: 120_000 }, async () => {
  const root = await copyApp();
  const folder = join(root, ".next-bridge/generated");
  const read = async () => {
    const names = (await readdir(folder)).sort();
    return Promise.all(
      names.map(async (name) => {
        const path = join(folder, name);
        return [name, await readFile(path, "utf8"), (await stat(path, { bigint: true })).mtimeNs];
      }),
    );
  };
  await generate({ root });
  const before = await read();

  const files = (await readdir(join(root, "app"), { recursive: true })).filter((name) => name.endsWith("route.go"));
  for (const name of files) await edit(root, join("app", name), "\nfunc ", "\n// A secret remark.\nfunc ");
  await edit(root, "internal/blog/blog.go", "\tTitle ", "\t// A secret title.\n\tTitle ");
  const scans = new Map<string, ScanResult>();
  await generate({ root, scans });
  expect(await read()).toEqual(before);

  const routes = [...scans.values()].flatMap((scan) => scan.routes);
  const types = Object.assign({}, ...[...scans.values()].map((scan) => scan.types));
  const { operations, named } = goSchemas({ routes, types });
  expect(operations.size).toBeGreaterThan(0);
  for (const { description } of operations.values()) expect(description).toBe("A secret remark.");
  const posts = [...named.values()].filter(({ name, folder }) => name === "Post" && folder.endsWith("/blog"));
  expect(posts.length).toBeGreaterThan(0);
  for (const { schema } of posts) expect(schema.properties).toMatchObject({ title: { description: "A secret title." } });
});

// ---------------------------------------------------------------------------
// The server
// ---------------------------------------------------------------------------

/**
 * Checks the keywords that goSchemas uses. A format only describes a value in JSON Schema 2020-12. That matters
 * for two of them, because Go accepts a little more: "é@example.com" as an email, and "10:00:00,5" in a time.
 */
function accepts(schema: JsonSchema, value: unknown, named: ApiSchemas["named"]): boolean {
  const { $ref, type, anyOf, format, ...rest } = schema as JsonSchema & {
    $ref?: string;
    type?: string | string[];
    anyOf?: JsonSchema[];
    format?: string;
  };
  if ($ref !== undefined && !accepts(named.get($ref)!.schema, value, named)) return false;
  if (anyOf && !anyOf.some((option) => accepts(option, value, named))) return false;
  const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (type && ![type].flat().some((name) => name === actual || (name === "integer" && Number.isInteger(value)))) return false;
  if (format === "uuid" && typeof value === "string" && !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)) return false;
  const size = typeof value === "string" ? [...value].length : Array.isArray(value) ? value.length : value && Object.keys(value).length;
  const object = actual === "object" ? (value as Record<string, unknown>) : undefined;
  return Object.entries(rest).every(([keyword, param]) => {
    const limit = param as number;
    switch (keyword) {
      case "description":
      case "contentEncoding":
        return true;
      case "enum":
        return (param as unknown[]).includes(value);
      case "minimum":
        return actual !== "number" || (value as number) >= limit;
      case "maximum":
        return actual !== "number" || (value as number) <= limit;
      case "exclusiveMinimum":
        return actual !== "number" || (value as number) > limit;
      case "exclusiveMaximum":
        return actual !== "number" || (value as number) < limit;
      case "minLength":
      case "minItems":
      case "minProperties":
        return actual !== sized[keyword] || (size as number) >= limit;
      case "maxLength":
      case "maxItems":
      case "maxProperties":
        return actual !== sized[keyword] || (size as number) <= limit;
      case "items":
        return !Array.isArray(value) || value.every((item) => accepts(param as JsonSchema, item, named));
      case "properties":
        return !object || Object.entries(param as object).every(([name, item]) => !Object.hasOwn(object, name) || accepts(item, object[name], named));
      case "additionalProperties":
        return !object || Object.values(object).every((item) => accepts(param as JsonSchema, item, named));
      case "required":
        return !object || (param as string[]).every((name) => Object.hasOwn(object, name));
    }
    throw new Error(`The test does not know the keyword ${keyword}`);
  });
}
const sized: Record<string, string> = {
  ...{ minLength: "string", maxLength: "string", minItems: "array", maxItems: "array" },
  ...{ minProperties: "object", maxProperties: "object" },
};

describe("compared with the Go SDK", () => {
  let schemas: ApiSchemas;
  let ask: (inputs: ({ body: string } | { query: string })[]) => Promise<{ status: number; body: string }[]>;

  beforeAll(async () => {
    // The routes are part of a copy of the SDK, so that they use its real dependencies.
    const root = await temporaryFolder();
    await cp(join(packageRoot, "go"), root, { recursive: true, filter: (name) => !name.endsWith("_test.go") });
    await cp(join(packageRoot, "test/fixtures/openapi-go"), root, { recursive: true });
    await mkdir(join(root, "bin"));
    const env = { ...process.env, GOWORK: "off" };
    const run = (file: string, args: string[], input = "") =>
      new Promise<string>((resolve, reject) => {
        const child = execFile(file, args, { cwd: root, env, maxBuffer: 2 ** 30 }, (error, stdout, stderr) =>
          error ? reject(new Error(stderr, { cause: error })) : resolve(stdout),
        );
        child.stdin!.end(input);
      });
    const scans = new Map<string, ScanResult>();
    await writeFile(join(root, "tsconfig.json"), "{}");
    const [{ diagnostics }] = await Promise.all([generate({ root, scans }), run("go", ["build", "-o", "bin/check", "./cmd/check"])]);
    expect(diagnostics.filter(({ severity }) => severity === "error")).toEqual([]);
    const found = [...scans.values()];
    schemas = goSchemas({
      routes: found.flatMap((scan) => scan.routes),
      types: Object.assign({}, ...found.map((scan) => scan.types)),
    });
    ask = async (inputs) => {
      const lines = (await run(join(root, "bin/check"), [], inputs.map((input) => JSON.stringify(input)).join("\n"))).trimEnd().split("\n");
      expect(lines).toHaveLength(inputs.length);
      return lines.map((line) => ({ status: Number(line.slice(0, 3)), body: line.slice(4) }));
    };
  }, 180_000);

  const uuid = "0b9f7d6e-3c1a-4f7e-9d3b-2a1c5e8f7a6b";
  /** JSON of values, because some numbers have no exact value here. */
  const literals = [
    "null", "true", "false",
    ...["0", "-0", "1", "-1", "2", "3", "4", "5", "15", "1.0", "1.5", "0.1", "0.10000000149", "3e0", "1e400", "127", "128", "-128", "-129"],
    ...["255", "256", "32767", "32768", "65535", "65536", "2147483647", "2147483648", "4294967295", "4294967296"],
    ...["9007199254740991", "9007199254740993", "9223372036854775807", "9223372036854775808", "18446744073709551615"],
  ];
  const others: unknown[] = [
    ...["low", "", "a", "b", "ab", "abc", "b c", "abcd", "LOW", "1", "15", "true", "-3", '"a"', '"c"', '""', "é", "éé", "ééé", "éééé"],
    ...["😀", "😀😀", "😀😀😀", "😀😀😀😀", "e\u0301", "a\nb", "\u0000\u0000\u0000", "YWJj", "YWJj\n", "127.0.0.1", "::1%eth0"],
    ...[uuid, uuid.toUpperCase(), uuid.replaceAll("-", ""), "a@example.com", "é@example.com", "a@b", "@", "A <a@example.com>"],
    ...["0001-01-01T00:00:00Z", "2026-12-25T10:00:00.123+07:00", "2026-12-25T10:00:00,5Z", "2026-12-25", "2026-12-25t10:00:00z"],
    ...[[], [""], ["a"], ["abc"], ["abc", "abcd"], ["a", "b"], ["a", "a"], ["", ""], ["abc", ""], ["a", "b", "c"], [null], [null, "abc"]],
    ...[[1], [1, 2], [128, 1], [1, 2, 3], [[]], [["a"]], [["abc"], ["abc"]], [["abc"], []], [{}], [{ name: "" }], [{ name: "abc" }]],
    ...[[{ name: "abc" }, { name: "ab" }], {}, { a: "" }, { a: "abc" }, { ab: "abc" }, { ab: "a" }, { a: "abc", ab: "abc" }, { a: 1 }, { a: 128 }],
    ...[{ a: null }, { "": { name: "abc" } }, { a: { name: "" } }, { a: { name: "abc" } }, { name: "" }, { name: "ab" }, { name: "abc", more: 1 }, { A: [1] }],
    ...[{ inner: { name: "" } }, { inner: { name: "abc" } }],
    ...["", "abcd"].map((name) => ({ name: "", children: [{ name, children: [], next: [] }] })),
    { name: "", children: [], parent: { name: "abc", children: [], next: [null] } },
    { name: "", children: [], parent: null, next: [{ name: "abc", children: [] }] },
  ];
  const candidates = [...literals, ...others.map((value) => JSON.stringify(value))];

  it("never rejects a body that the server accepts, or what it answers", { timeout: 120_000 }, async () => {
    const { body, output } = schemas.operations.get("check.echo")!;
    const id = [...schemas.named.values()].find(({ name, direction }) => name === "Types" && direction === "request")!;
    const fields = Object.keys(id.schema.properties as object);
    // First find a value for every field that the server accepts. It reports all fields that are still wrong at once.
    const print = (members: Record<string, string | undefined>) =>
      `{${Object.entries(members).flatMap(([name, value]) => (value === undefined ? [] : [`${JSON.stringify(name)}:${value}`])).join(",")}}`;
    const next = Object.fromEntries(fields.map((name) => [name, 0]));
    const valid = () => Object.fromEntries(fields.map((name) => [name, candidates[next[name]!]]));
    for (let answer = (await ask([{ body: print(valid()) }]))[0]!; answer.status !== 200; ) {
      const { issues } = JSON.parse(answer.body).data as { issues: { path: string }[] };
      for (const name of new Set(issues.map(({ path }) => path.split(".")[1]!))) {
        expect(++next[name]!, `no value is right for ${name}`).toBeLessThan(candidates.length);
      }
      answer = (await ask([{ body: print(valid()) }]))[0]!;
    }

    // Then change one field at a time, or leave it out.
    const inputs = fields.flatMap((name) => [undefined, ...candidates].map((value) => ({ name, text: print({ ...valid(), [name]: value }), value })));
    const answers = await ask(inputs.map(({ text }) => ({ body: text })));
    const wrong: string[] = [];
    const lax = new Map<string, number>();
    let [accepted, both] = [0, 0];
    for (const [i, { name, text, value }] of inputs.entries()) {
      const { status, body: sent } = answers[i]!;
      const fits = accepts(body!.schema, JSON.parse(text), schemas.named);
      if (status === 200) {
        accepted++;
        if (!fits) wrong.push(`request ${name}: ${value}`);
        // The types of the caller also promise the constants of a type, which Go does not check.
        const isEnum = ["level", "pointerLevel"].includes(name) && !['"low"', "null", undefined].includes(value);
        if (!isEnum && !accepts(output!, JSON.parse(sent), schemas.named)) wrong.push(`response ${name}: ${value}`);
      } else if (fits) lax.set(name, (lax.get(name) ?? 0) + 1);
      else both++;
    }
    expect(wrong).toEqual([]);
    expect(accepted).toBeGreaterThan(1000);
    expect(both).toBeGreaterThan(5000);
    // For these, the schema is meant to be exact, or a rule would have been left out by accident.
    const exact = [
      ...["string", "bool", "int8", "int16", "int32", "uint8", "uint16", "uint32", "slice", "array", "map", "pointers", "pointer"],
      ...["min", "max", "len", "gt", "gte", "lt", "lte", "tightest", "oneof", "skipPointer", "skipEnum", "namedOneof"],
      ...["intMin", "intLen", "intBetween", "intOneof", "intPointer", "namedAge", "floatGt", "floatLen"],
      ...["list", "listDive", "listStructs", "listNested", "listPointer", "namedList", "namedStructs", "fixed", "mapRules"],
      ...["struct", "structPointer"],
    ];
    expect(exact.filter((name) => !fields.includes(name))).toEqual([]);
    expect(Object.fromEntries(exact.flatMap((name) => (lax.has(name) ? [[name, lax.get(name)]] : [])))).toEqual({});
  });

  it("never rejects a query that the server accepts", { timeout: 60_000 }, async () => {
    const { query } = schemas.operations.get("search.search")!;
    const texts = ["", "a", "ab", "abc", "é", "1", "2", "3", "-1", "127", "128", "1.5", "true", "false", "2026-12-25T10:00:00Z"];
    const lists = [[], ...texts.map((text) => [text]), ["ab", "abc"], ["ab", ""], ["1", "2"], ["1", "a"]];
    const valid: Record<string, string[]> = {
      ...{ text: ["ab"], int: ["2"], float: ["1"], bool: ["true"], time: ["2026-12-25T10:00:00Z"], listMin: ["a"] },
    };
    const print = (members: Record<string, string[]>) =>
      new URLSearchParams(Object.entries(members).flatMap(([name, list]) => list.map((text) => [name, text]))).toString();
    const inputs = query.flatMap((parameter) => lists.map((list) => ({ parameter, list })));
    const answers = await ask(inputs.map(({ parameter, list }) => ({ query: print({ ...valid, [parameter.name]: list }) })));
    /** Reads a text as the type in the schema, like every client does the other way around. */
    const read = (schema: JsonSchema, text: string) => {
      const isText = [schema.type].flat().includes("string");
      return isText ? text : schema.type === "boolean" ? text === "true" : Number(text);
    };
    const wrong: string[] = [];
    let accepted = 0;
    for (const [i, { parameter, list }] of inputs.entries()) {
      if (answers[i]!.status !== 204) continue;
      accepted++;
      const { name, schema, required } = parameter;
      const isList = schema.type === "array";
      if (list.length === 0 && required) wrong.push(`${name} is missing`);
      const value = isList ? list.map((text) => read(schema.items as JsonSchema, text)) : list.length > 0 ? read(schema, list[0]!) : undefined;
      if (value !== undefined && !accepts(schema, value, schemas.named)) wrong.push(`${name}: ${JSON.stringify(value)}`);
    }
    expect(wrong).toEqual([]);
    expect(accepted).toBeGreaterThan(50);
  });
});
