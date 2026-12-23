import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { emit } from "../../src/codegen/emit";
import { generate } from "../../src/codegen/index";
import type { InputField, RouteIR, TypeDef, TypeRef, ValidateRule, Validators } from "../../src/codegen/ir";
import { packageRoot, removeTemporaryFolders, temporaryFolder } from "./helpers";

afterAll(removeTemporaryFolders);

const examples = join(packageRoot, "test/fixtures/ir/validators");

/** Runs manifest.validators.ts. An imported schema becomes "<specifier> <export>.<members>". */
function run(code: string): Validators {
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const name = (text: string): unknown =>
    new Proxy({}, { get: (_, key) => (key === "toJSON" ? () => text : name(`${text}.${String(key)}`)) });
  const exports: { validators?: Validators } = {};
  const require = (specifier: string) =>
    new Proxy({}, { get: (_, key) => (key === "__esModule" ? true : name(`${specifier} ${String(key)}`)) });
  new Function("exports", "require", outputText)(exports, require);
  return JSON.parse(JSON.stringify(exports.validators));
}

const emitFile = (...args: Parameters<typeof emit>) => emit(...args)["manifest.validators.ts"]!;
const options = { basePath: "", trailingSlash: false };

it("gives the validators of each example for its Go code", { timeout: 120_000 }, async () => {
  const files = await readdir(examples);
  expect(files).toHaveLength(3);
  for (const file of files) {
    const example = JSON.parse(await readFile(join(examples, file), "utf8"));
    const folder = await temporaryFolder();
    const root = join(folder, "app");
    await mkdir(dirname(join(root, example.file)), { recursive: true });
    await writeFile(join(root, example.file), example.go.join("\n"));
    const sdk = join(packageRoot, "test/fixtures/ir/go-sdk");
    await writeFile(
      join(root, "go.mod"),
      `module example.com/app\n\ngo 1.26.0\n\nrequire github.com/nrmadi02/next-bridge/go v0.0.0\n\nreplace github.com/nrmadi02/next-bridge/go => ${sdk}\n`,
    );
    await generate({ root });
    const text = await readFile(join(root, ".next-bridge/generated/manifest.validators.ts"), "utf8");
    expect(run(text)).toEqual(example.validators);
    expect(text).not.toMatch(/\.go\b|example\.com|Address|Status|Audit/);
  }
});

// ---------------------------------------------------------------------------
// Go
// ---------------------------------------------------------------------------

const always = { optional: false, nullable: false };
const string: TypeRef = { kind: "string" };
const int: TypeRef = { kind: "integer", format: "int" };
const float: TypeRef = { kind: "float", format: "float64" };
const list = (items: TypeRef): TypeRef => ({ kind: "array", items });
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

const field = (name: string, type: TypeRef, tag = "", more: Partial<InputField> = {}) => ({
  ...{ name, type, pointer: false, request: always, response: always, validate: parse(tag), ...more },
});
const struct = (...fields: ReturnType<typeof field>[]): TypeRef => ({ kind: "struct", fields });
const define = (types: Record<string, TypeRef>): Record<string, TypeDef> =>
  Object.fromEntries(Object.entries(types).map(([id, type]) => [id, { name: id, package: "p", type }]));

const goRoute = (name: string, body: InputField | null, more: Partial<RouteIR> = {}): RouteIR => ({
  ...{ runtime: "go", kind: "json", method: "POST", path: "/api/x", namespace: ["x"], name, params: [], input: "none" },
  ...{ body: body !== null, source: { file: "app/api/x/route.go", line: 1 } },
  go: { request: { kind: "request", path: [], query: [], form: [], body }, response: { kind: "empty" }, errors: [] },
  ...more,
});

function checkOf(body: InputField, types: Record<string, TypeRef> = {}) {
  const validators = run(emitFile({ routes: [goRoute("send", body)], types: define(types) }, options));
  const check = validators.operations["x.send"];
  if (check?.runtime !== "go") throw new Error("no Go check");
  return { body: check.body!, types: validators.types };
}
const rulesOf = (type: TypeRef, tag: string, more: Partial<InputField> = {}, types: Record<string, TypeRef> = {}) =>
  checkOf(field("body", type, tag, more), types).body.rules;

it("does not judge the zero value of a struct whose fields are not known yet", () => {
  const types = {
    "p.Page": struct(field("rows", list(ref("p.Row"))), field("at", { kind: "time" })),
    "p.Row": struct(field("page", ref("p.Page"), "omitempty")),
  };
  const row = checkOf(field("body", ref("p.Page")), types).types[1];
  expect(row).toMatchObject({ fields: [{ name: "page", rules: [{ rule: "stop" }] }] });
});

describe("rules", () => {
  const number = (param: number) => [{ rule: "min", param }];

  it.each<[string, TypeRef, string, unknown]>([
    ["a negative number", int, "min=-5", number(-5)],
    ["the largest safe integer", int, "min=9007199254740991", number(Number.MAX_SAFE_INTEGER)],
    ["an unsafe integer", int, "min=9007199254740992", undefined],
    ["hexadecimal", int, "min=0x10", undefined],
    ["octal", int, "min=010", undefined],
    ["underscores", int, "min=1_000", undefined],
    ["a plus sign", int, "min=+1", undefined],
    ["a duration", int, "min=1h", undefined],
    ["a fraction for an integer", int, "min=1.5", undefined],
    ["no parameter", int, "min", undefined],
    ["an empty parameter", int, "min=", undefined],
    ["spaces", int, "min= 1", undefined],
    ["a negative number for an unsigned type", { kind: "integer", format: "uint8" }, "min=-1", undefined],
    ["zero for an unsigned type", { kind: "integer", format: "uint64" }, "min=0", number(0)],
    ["a fraction", float, "min=-0.25", number(-0.25)],
    ["an exponent", float, "min=1e3", number(1000)],
    ["a number that is too large", float, "min=1e999", undefined],
    ["a fraction without digits", float, "min=.5", undefined],
    ["infinity", float, "min=Inf", undefined],
    ["a hexadecimal float", float, "min=0x1p4", undefined],
    ["a float32", { kind: "float", format: "float32" }, "omitempty,min=1", undefined],
    ["a boolean", { kind: "boolean" }, "min=1", undefined],
    ["a fraction for a string", string, "min=1.5", undefined],
  ])("reads %s", (_, type, tag, rules) => {
    expect(rulesOf(type, tag)).toEqual(rules);
  });

  it.each<[string, TypeRef, string, unknown]>([
    ["quotes", string, "oneof=a 'b c'  d''e ''", [["a", "b c", "de", ""]]],
    ["an unfinished quote", string, "oneof='a b", [["a", "b"]]],
    ["whitespace of Go", string, "oneof=a\u00a0b\u000bc\td\u2003e", [["a\u00a0b\u000bc", "d\u2003e"]]],
    ["integers", int, "oneof=1 2", [["1", "2"]]],
    ["a float", float, "oneof=1 2", undefined],
    ["no values", string, "oneof=", undefined],
    ["no parameter", string, "oneof", undefined],
  ])("splits oneof with %s", (_, type, tag, values) => {
    expect(rulesOf(type, tag)?.map((rule) => "values" in rule && rule.values)).toEqual(values);
  });

  it("only checks uuid and email on strings", () => {
    expect(rulesOf(string, "uuid,email")).toEqual([{ rule: "uuid" }, { rule: "email" }]);
    expect(rulesOf(int, "uuid,email")).toBeUndefined();
  });

  it.each<[string, TypeRef, string, unknown]>([
    ["keeps rules behind an unknown one", string, "alpha,min=1", number(1)],
    ["ends at omitzero", string, "min=1,omitzero,max=2", [...number(1), { rule: "stop" }]],
    ["ends at structonly", string, "structonly,min=1", [{ rule: "stop" }]],
    ["ends at endkeys", string, "min=1,endkeys", [...number(1), { rule: "stop" }]],
    ["leaves out omitnil for a string", string, "omitnil,min=1", number(1)],
    ["leaves out omitnil for a fixed array", { ...list(int), length: 2 } as TypeRef, "omitnil,min=1", number(1)],
    ["ends at omitempty of a fixed array", { ...list(int), length: 2 } as TypeRef, "omitempty,dive,min=1", [{ rule: "stop" }]],
    ["dives twice", list(list(int)), "dive,dive,min=1", [{ rule: "dive", rules: [{ rule: "dive", rules: number(1) }] }]],
    ["leaves out dive without rules", list(string), "dive,alpha", undefined],
    ["leaves out rules of the keys, and looks inside a struct",
      { kind: "map", values: { kind: "nullable", type: struct() } }, "dive,keys,max=2,endkeys", [{ rule: "dive", rules: [] }]],
    ["does not look behind two pointers without rules behind the keys, like Go",
      { kind: "map", values: { kind: "nullable", type: { kind: "nullable", type: struct() } } }, "dive,keys,max=2,endkeys", undefined],
    ["leaves out rules of the keys", { kind: "map", values: string }, "dive,keys,min=2,endkeys", undefined],
    ["ends at a dive that Go panics on", string, "dive,min=1", undefined],
    ["leaves out all alternatives", int, "min=1|eq=0,max=3", [{ rule: "max", param: 3 }]],
    ["leaves out dive behind an unknown rule", list(string), "unique,max=3,dive,min=1", [{ rule: "max", param: 3 }]],
    ["leaves out dive behind unknown alternatives", list(string), "len=0|unique,dive,min=1", undefined],
    ["leaves out dive behind a parameter it cannot read", list(string), "min=010,dive,min=1", undefined],
    ["leaves out only the inner dive", list(list(string)), "dive,unique,dive,min=1", undefined],
    ["keeps dive behind required", list(string), "required,dive,required,min=1", [{ rule: "dive", rules: number(1) }]],
    ["leaves out dive behind required of a fixed array", { ...list(int), length: 2 } as TypeRef, "required,max=2,dive,min=1", [{ rule: "max", param: 2 }]],
    ["leaves out required of a string", string, "required,min=1", number(1)],
    ["turns required of a struct into omitempty", struct(), "required", [{ rule: "omitempty" }]],
    ["ends at required of a struct that can be zero", struct(field("at", { kind: "time" })), "required", [{ rule: "stop" }]],
    ["ends at an unknown rule of a struct", struct(), "omitempty,custom", [{ rule: "omitempty" }, { rule: "stop" }]],
    ["ends at an unknown rule of a struct in a list", list(struct()), "dive,custom", [{ rule: "dive", rules: [{ rule: "stop" }] }]],
  ])("%s", (_, type, tag, rules) => {
    expect(rulesOf(type, tag)).toEqual(rules);
  });

  it("leaves out required of a pointer, which always has a value when the rules run", () => {
    expect(rulesOf(struct(), "required", { pointer: true })).toBeUndefined();
    expect(rulesOf({ ...list(int), length: 2 } as TypeRef, "required,dive,min=1", { pointer: true })).toEqual([
      { rule: "dive", rules: number(1) },
    ]);
    expect(rulesOf(struct(), "custom", { pointer: true })).toEqual([{ rule: "stop" }]);
  });

  it("does not check content that it cannot read", () => {
    for (const kind of ["time", "text", "bytes", "unknown"] as const) {
      const { body } = checkOf(field("body", { kind }, "omitempty,min=1"));
      expect(body).toEqual({ name: "body", type: { kind: kind === "unknown" ? kind : "text" } });
    }
    expect(checkOf(field("body", { kind: "float", format: "json.Number" }, "min=1")).body).toEqual({
      ...{ name: "body", type: { kind: "unknown" } },
    });
  });

  it("only stops a conditional field", () => {
    expect(rulesOf(string, "omitempty,min=1", { conditional: true })).toEqual([{ rule: "stop" }]);
    expect(rulesOf(struct(field("a", string, "min=1")), "", { conditional: true })).toEqual([{ rule: "stop" }]);
  });

  it("uses the rules of a quoted number, but not of a quoted string", () => {
    expect(rulesOf(int, "min=1", { quoted: true })).toEqual(number(1));
    expect(rulesOf(string, "min=1", { quoted: true })).toBeUndefined();
  });

  it("does not use omitempty for a struct that can be zero without looking like it", () => {
    const omitempty = [{ rule: "omitempty" }];
    const stop = [{ rule: "stop" }];
    const cases: [TypeRef, unknown][] = [
      [struct(field("a", string), field("b", list({ kind: "time" }))), omitempty],
      [struct(field("a", { kind: "time" }, "", { pointer: true })), omitempty],
      [struct(field("a", { kind: "time" })), stop],
      [struct(field("a", { kind: "unknown" })), stop],
      [struct(field("a", int, "", { quoted: true })), stop],
      [struct(field("a", { kind: "float", format: "float32" })), stop],
      [struct(field("a", ref("p.Named"))), stop],
    ];
    const types = { "p.Named": struct(field("at", { kind: "time" })) };
    for (const [type, rules] of cases) {
      expect(rulesOf(type, "omitempty", {}, types)).toEqual(rules);
      expect(rulesOf(type, "omitempty", { pointer: true }, types)).toEqual(omitempty);
    }
  });
});

describe("types", () => {
  it("ends for a recursive type that is not a struct", () => {
    const types = { "p.T": list(ref("p.T")), "p.A": list(ref("p.B")), "p.B": { kind: "map", values: ref("p.A") } as TypeRef };
    expect(checkOf(field("body", ref("p.T"), "max=2,dive,max=1"), types)).toEqual({
      types: [],
      body: {
        ...{ name: "body", type: { kind: "array", items: { kind: "unknown" } } },
        rules: [{ rule: "max", param: 2 }],
      },
    });
    expect(checkOf(field("body", ref("p.A")), types).body.type).toEqual({
      ...{ kind: "array", items: { kind: "map", values: { kind: "unknown" } } },
    });
  });

  it("describes a struct completely, wherever it is used first", () => {
    const types = { "p.Tree": { kind: "map", values: ref("p.Node") } as TypeRef, "p.Node": struct(field("children", ref("p.Tree"))) };
    const children = { kind: "map", values: { kind: "ref", type: 0 } };
    expect(checkOf(field("body", ref("p.Tree")), types)).toEqual({
      types: [{ kind: "struct", fields: [{ name: "children", type: children }] }],
      body: { name: "body", type: children },
    });
  });

  it("does not depend on the order of the routes, and leaves out operations without input", () => {
    const types = define({ "p.A": struct(field("a", string)), "p.B": struct(field("b", string)) });
    const routes = [
      goRoute("b", field("body", ref("p.B"))),
      goRoute("a", field("body", ref("p.A"))),
      goRoute("none", null, { go: { request: { kind: "empty" }, response: string, errors: [] } }),
      goRoute("nothing", null),
    ];
    const text = emitFile({ routes, types }, options);
    expect(emitFile({ routes: routes.toReversed(), types }, options)).toBe(text);
    const { operations } = run(text);
    expect(operations).toMatchObject({ "x.a": { body: { type: { type: 0 } } }, "x.b": { body: { type: { type: 1 } } } });
    expect(Object.keys(operations)).toEqual(["x.a", "x.b"]);
  });
});

// ---------------------------------------------------------------------------
// TS
// ---------------------------------------------------------------------------

describe("schemas", () => {
  const tsRoute = (name: string, ts: NonNullable<RouteIR["ts"]>, file = "app/api/x/[id]/route.ts"): RouteIR => ({
    ...{ runtime: "ts", kind: "json", method: "POST", path: "/api/x", namespace: ["x"], name, params: [], input: "none" },
    ...{ body: false, source: { file, line: 1 }, ts },
  });
  const from = (specifier: string, name: string, ...members: string[]) => ({
    ...{ from: "import" as const, specifier, export: name, members, line: 1 },
  });
  const emitRoutes = (...routes: RouteIR[]) => emitFile({ routes, types: {} }, options);

  it("imports the same schemas", () => {
    const text = emitRoutes(
      tsRoute("a", { schemas: { params: from("./schema", "default"), body: from("../s.js", "delete", "a-b", "in") } }),
      tsRoute("b", { schemas: { query: from("@/lib/s", "my-name"), body: from("schemas", "x") }, arrays: ["tags"] }),
      tsRoute("c", { schemas: { params: from("./schema", "default"), form: from("..", "f") }, arrays: [] }),
      tsRoute("d", { schemas: { body: { from: "inline", line: 1 } } }),
    );
    expect(text.split("\nexport")[0]).toBe(`// Generated by next-bridge. Do not edit.
import type { Validators } from "next-go-bridge/client";
import { default as schema1 } from "../../app/api/x/[id]/schema";
import { delete as schema2 } from "../../app/api/x/s.js";
import { "my-name" as schema3 } from "@/lib/s";
import { x as schema4 } from "schemas";
import { f as schema5 } from "../../app/api/x/";
`);
    expect(text).toContain(`"x.a": { runtime: "ts", params: schema1, body: schema2["a-b"].in },`);
    expect(text).toContain(`"x.b": { runtime: "ts", query: schema3, arrays: ["tags"], body: schema4 },`);
    expect(text).toContain(`"x.c": { runtime: "ts", params: schema1, form: schema5 },`);
    expect(text).not.toContain("x.d");
  });

  it("leaves out query and form if the option arrays cannot be read", () => {
    const schemas = { params: from("./s", "p"), query: from("./s", "q"), form: from("./s", "f") };
    expect(run(emitRoutes(tsRoute("a", { schemas, arrays: "unknown" }))).operations).toEqual({
      "x.a": { runtime: "ts", params: "../../app/api/x/[id]/s p" },
    });
    expect(run(emitRoutes(tsRoute("a", { schemas: { query: from("./s", "q") }, arrays: "unknown" }))).operations).toEqual({});
  });

  it("leaves out skipped schemas and their imports", () => {
    const body = from("./server", "b");
    const routes = [tsRoute("a", { schemas: { params: from("./s", "p"), body } })];
    const text = emitFile({ routes, types: {} }, options, new Set([body]));
    expect(run(text).operations).toEqual({ "x.a": { runtime: "ts", params: "../../app/api/x/[id]/s p" } });
    expect(text).not.toContain("server");
  });
});
