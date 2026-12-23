import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { emit } from "../../src/codegen/emit";
import type { InputField, NextOptions, Presence, RouteIR, StructField, TypeDef, TypeRef } from "../../src/codegen/ir";
import { goldenText } from "./helpers";

const defaults: NextOptions = { basePath: "", trailingSlash: false };
const dir = join(import.meta.dirname, "../fixtures/ir");
const fixtures = readdirSync(dir).filter((file) => /\.(go|ts)\.json$/.test(file));
const load = (file: string) => JSON.parse(readFileSync(join(dir, file), "utf8"));

/** Runs the manifest the way a bundler sees it, without types. */
function run(code: string) {
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false },
  });
  const exports: Record<string, unknown> = {};
  const require = (name: string) => {
    throw new Error(`the manifest imports ${name}`);
  };
  new Function("exports", "require", outputText)(exports, require);
  return { exports, code: outputText };
}

describe.each(fixtures)("%s", (file) => {
  const { scan, manifest } = load(file);
  const output = emit(scan, manifest);

  it("matches the golden file", async () => {
    await expect(goldenText(output)).toMatchFileSnapshot(`golden/${file.replace(".json", ".txt")}`);
  });

  it("has a manifest with the expected data and nothing else at runtime", () => {
    const { exports, code } = run(output["manifest.client.ts"]!);
    expect({ ...exports }).toEqual({ manifest });
    expect(code).not.toMatch(/route"|Check|params" schema|runtime/);
  });
});

it("does not mention route files or Go types in the client manifest", () => {
  for (const file of fixtures) {
    expect(emit(load(file).scan, defaults)["manifest.client.ts"]).not.toMatch(/\broute\b|\.go\b|typeof import|example\.com/);
  }
});

// The ESLint rules of create-next-app reject `{}` as a type, and warn about a comment that turns off nothing.
it("turns ESLint off only in types with an empty object", () => {
  const outputs = [...fixtures.map((file) => emit(load(file).scan, defaults)), emit({ routes: [], types: {} }, defaults)];
  const found = new Set<boolean>();
  for (const { "types.d.ts": types, ...others } of outputs) {
    const empty = types!.includes("{}");
    expect(types!.startsWith("/* eslint-disable */\n")).toBe(empty);
    found.add(empty);
    for (const code of Object.values(others)) expect(code).not.toMatch(/eslint-disable|\{\} extends/);
  }
  expect(found.size).toBe(2);
});

describe("direct calls", () => {
  const scans = fixtures.map((file) => load(file).scan);
  const routes: RouteIR[] = scans.flatMap((scan) => scan.routes);
  const types = Object.assign({}, ...scans.map((scan) => scan.types));
  const emitDirect = (routes: RouteIR[]) => emit({ routes, types }, defaults)["manifest.direct.ts"]!;
  const entries = (code: string) => [...code.matchAll(/^ {2}"(.*)": \(\) => import\("(.*)"\),$/gm)].map(([, id, path]) => [id, path]);

  it("has the route of every TS operation, with the keys of the manifest", () => {
    const ts = routes.filter((route) => route.runtime === "ts");
    const { exports } = run(emit({ routes: ts, types: {} }, defaults)["manifest.client.ts"]!);
    const { operations } = exports.manifest as { operations: object };
    expect(ts.length).toBeLessThan(routes.length);
    expect(entries(emitDirect(routes)).map(([id]) => id)).toEqual(Object.keys(operations));
  });

  it("imports the same module for the operations of one route", () => {
    const [route] = load("get-by-id.ts.json").scan.routes;
    const file = "src/app/api/(blog)/post/[id]/route.tsx";
    const pair = ["remove", "getById"].map((name) => ({ ...route, name, source: { file, line: 1 } }));
    const path = "../../src/app/api/(blog)/post/[id]/route";
    const id = (name: string) => [...route.namespace, name].join(".");
    expect(entries(emitDirect(pair))).toEqual([[id("getById"), path], [id("remove"), path]]);
  });

  it("cannot be used in the browser, and has no static import of a route", () => {
    for (const code of [emitDirect(routes), emitDirect([])]) {
      expect([...code.matchAll(/^(?:import|export) .*$/gm)].map(([line]) => line)).toEqual([
        'import "server-only";',
        'import type { DirectRoutes } from "next-go-bridge/client/server";',
        expect.stringMatching(/^export const direct: DirectRoutes = \{/),
      ]);
    }
  });
});

it("writes the Next options into the manifest", () => {
  const { exports } = run(emit({ routes: [], types: {} }, { basePath: "/docs", trailingSlash: true })["manifest.client.ts"]!);
  expect(exports.manifest).toEqual({ version: 1, basePath: "/docs", trailingSlash: true, operations: {} });
});

it("does not depend on the order of the routes", () => {
  const scans = fixtures.filter((file) => file.endsWith(".go.json")).map((file) => load(file).scan);
  const types = Object.assign({}, ...scans.map((scan) => scan.types));
  const routes = scans.flatMap((scan) => scan.routes);
  const reversed = Object.fromEntries(Object.entries(types).reverse()) as typeof types;
  expect(emit({ routes: routes.toReversed(), types: reversed }, defaults)).toEqual(emit({ routes, types }, defaults));
});

// ---------------------------------------------------------------------------
// Go types
// ---------------------------------------------------------------------------

const always: Presence = { optional: false, nullable: false };
const string: TypeRef = { kind: "string" };
const ref = (id: string): TypeRef => ({ kind: "ref", id });
const input = (name: string, type: TypeRef, request = always): InputField => ({
  ...{ name, type, request, pointer: false, validate: [] },
});
const field = (name: string, type: TypeRef, request = always, response = always): StructField => ({
  ...input(name, type, request),
  response,
});
const struct = (...fields: StructField[]): TypeRef => ({ kind: "struct", fields });
const define = (id: string, type: TypeRef, typeArgs?: TypeRef[]): [string, TypeDef] => {
  const [, pkg = "", name = ""] = /^(.*?)\.([^./[]+)(?:\[.*\])?$/.exec(id.replace("example.com", "example")) ?? [];
  return [id, { name, package: pkg.replace("example", "example.com"), type, ...(typeArgs && { typeArgs }) }];
};

/** Emits one Go operation for each response type, and optionally one with a body. */
function typesOf(types: [string, TypeDef][], responses: TypeRef[], body?: InputField, errors: [string, TypeRef][] = []) {
  const source = { file: "app/api/x/route.go", line: 1 };
  const route = (name: string, response: TypeRef, body: InputField | null): RouteIR => ({
    ...{ runtime: "go", kind: "json", method: "POST", path: "/api/x", namespace: ["x"], params: [], input: "none" },
    ...{ name, body: body !== null, source },
    go: {
      request: { kind: "request", path: [], query: [], form: [], body },
      response,
      errors: errors.map(([code, data]) => ({ code, data, status: 409, source })),
    },
  });
  const routes = responses.map((response, index) => route(`op${index}`, response, null));
  if (body) routes.push(route("send", { kind: "empty" }, body));
  return emit({ routes, types: Object.fromEntries(types) }, defaults)["types.d.ts"]!;
}
const namesIn = (output: string) => [...output.matchAll(/^export type (\S+) =/gm)].map((match) => match[1]);
const outputs = (output: string) => [...output.matchAll(/^ +output: (.*);$/gm)].map((match) => match[1]);

describe("names of Go types", () => {
  it("adds folders of the package until the names differ", () => {
    const ids = ["m/a/post/[id].Res", "m/a/user/[id].Res", "m/other.Res", "m/blog.Post"];
    const output = typesOf(ids.map((id) => define(id, struct())), ids.map(ref));
    expect(outputs(output).slice(0, 4)).toEqual(["PostIdRes", "UserIdRes", "OtherRes", "Post"]);
  });

  it("numbers types of one package that only differ in case", () => {
    const output = typesOf([define("m.post", struct()), define("m.Post", string)], [ref("m.post"), ref("m.Post")]);
    expect(outputs(output).slice(0, 2)).toEqual(["MPost2", "MPost"]);
  });

  it("names instances of a generic type after their arguments", () => {
    const page = (argument: string, type: TypeRef) => define(`m/x.Page[${argument}]`, struct(field("items", type)), [type]);
    const post = ref("m/x.Post");
    const types = [
      define("m/x.Post", struct()),
      page("m/x.Post", post),
      page("[]m/x.Post", { kind: "array", items: post }),
      page("*m/x.Post", { kind: "nullable", type: post }),
      page("map[string]int32", { kind: "map", values: { kind: "integer", format: "int32" } }),
    ];
    const output = typesOf(types, types.map(([id]) => ref(id)));
    expect(namesIn(output)).toEqual(["PageInt32Map", "PagePost", "PagePostArray", "PagePostOrNull", "Post"]);
  });

  it("avoids names that TypeScript or the generated file uses", () => {
    const ids = ["m/x.Api", "m/x.Operation", "m/x.TypesOf", "m/x.File", "m/x.Blob", "m/x.number", "m/x.delete", "2024.Api"];
    const output = typesOf(ids.map((id) => define(id, struct())), ids.map(ref));
    expect(namesIn(output)).toEqual(["Delete", "Number", "XApi", "XBlob", "XFile", "XOperation", "XTypesOf", "_2024Api"]);
  });

  it("uses the same prefix for both versions of a type", () => {
    const optional = { optional: true, nullable: true };
    const types = [
      define("m/blog.Post", struct(field("note", string, optional, { optional: false, nullable: true }))),
      define("m/shop.PostInput", struct()),
    ];
    const output = typesOf(types, [ref("m/blog.Post"), ref("m/shop.PostInput")], input("body", ref("m/blog.Post")));
    expect(namesIn(output)).toEqual(["BlogPost", "BlogPostInput", "ShopPostInput"]);
    expect(output).toContain("type BlogPostInput = {\n  note?: string | null;\n};");
    expect(output).toContain("type BlogPost = {\n  note: string | null;\n};");
  });
});

describe("versions of Go types", () => {
  const optional = { optional: true, nullable: false };
  const inner = define("m.Inner", struct(field("a", string, optional, always)));
  const outer = define("m.Outer", struct(field("list", { kind: "array", items: ref("m.Inner") }), field("self", ref("m.Outer"))));

  it("prints a type twice if a type inside it differs", () => {
    const output = typesOf([outer, inner], [ref("m.Outer")], input("body", ref("m.Outer")));
    expect(namesIn(output)).toEqual(["Inner", "InnerInput", "Outer", "OuterInput"]);
    expect(output).toContain("type OuterInput = {\n  list: InnerInput[];\n  self: OuterInput;\n};");
  });

  it("prints a type once if it is used in one direction", () => {
    const output = typesOf([outer, inner], [], input("body", ref("m.Outer")));
    expect(namesIn(output)).toEqual(["Inner", "Outer"]);
    expect(output).toContain("type Inner = {\n  a?: string;\n};");
  });
});

it("quotes and escapes names and values", () => {
  const type = struct(field("content-type", string), field('a"\\b', { kind: "enum", values: ['"', "\n"] }), field("$ok", string));
  const output = typesOf([define("m.T", type)], [ref("m.T")], undefined, [["not-an-id", string]]);
  expect(output).toContain('type T = {\n  "content-type": string;\n  "a\\"\\\\b": "\\"" | "\\n";\n  $ok: string;\n};');
  expect(output).toContain('"not-an-id": string;');
});

it("merges errors with the same code into a union", () => {
  const data = (name: string) => struct(field(name, string));
  const errors: [string, TypeRef][] = [
    ["A", ref("m.X")],
    ["B", { kind: "empty" }],
    ["A", { kind: "empty" }],
    ["A", ref("m.X")],
  ];
  const output = typesOf([define("m.X", data("x"))], [string], undefined, errors);
  expect(output).toMatch(/A: X \| undefined;\n +B: undefined;/);
});

it("allows undefined and null for an optional body", () => {
  const body = input("body", ref("m.X"), { optional: true, nullable: true });
  expect(typesOf([define("m.X", struct())], [], body)).toContain("body: X | null | undefined;");
});

it("has no check for a TS route without a params schema", () => {
  const { scan } = load("get-by-id.ts.json");
  expect(emit(scan, defaults)["manifest.client.ts"]).toContain("ParamChecks");
  scan.routes[0].ts.schemas = {};
  expect(emit(scan, defaults)["manifest.client.ts"]).not.toContain("Check");
});
