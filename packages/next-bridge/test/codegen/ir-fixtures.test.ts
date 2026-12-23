import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { InputField, Manifest, ScanResult, TypeRef } from "../../src/codegen/ir";

type Fixture = { scan: ScanResult; manifest: Manifest };

const root = join(import.meta.dirname, "../..");
const dir = join(root, "test/fixtures/ir");
const files = readdirSync(dir).filter((file) => /\.(go|ts)\.json$/.test(file));
const text = (file: string) => readFileSync(join(dir, file), "utf8");
const load = (file: string): Fixture => JSON.parse(text(file));

/** Type-checks values as object literals, so unknown properties are errors too. */
function check(sources: Record<string, string>): string[] {
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    types: [],
  };
  const virtual = new Map(Object.entries(sources).map(([name, code]) => [join(dir, `${name}.check.ts`), code]));
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists } = host;
  host.fileExists = (file) => virtual.has(file) || fileExists(file);
  host.getSourceFile = (file, ...rest) => {
    const code = virtual.get(file);
    return code === undefined ? getSourceFile(file, ...rest) : ts.createSourceFile(file, code, ts.ScriptTarget.ES2022);
  };
  const program = ts.createProgram([...virtual.keys()], options, host);
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const line = d.file ? d.file.getLineAndCharacterOfPosition(d.start ?? 0).line : 0;
    return `${d.file?.fileName}:${line + 1} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

const typed = (value: string) =>
  `import type { Manifest, ScanResult } from "../../../src/codegen/ir";\n` +
  `export const fixture: { scan: ScanResult; manifest: Manifest } = ${value};`;

/** Derives the manifest from the routes, independently of the emitter. */
function manifestOf(scan: ScanResult, { basePath, trailingSlash }: Manifest): Manifest {
  return {
    version: 1,
    basePath,
    trailingSlash,
    operations: Object.fromEntries(
      scan.routes.map((route) => [
        [...route.namespace, route.name].join("."),
        {
          kind: route.kind,
          method: route.method,
          segments: route.path
            .slice(1)
            .split("/")
            .map((segment) => {
              const name = /^\[+(?:\.\.\.)?([^\]]+)\]+$/.exec(segment)?.[1];
              return name === undefined ? segment : (route.params.find((param) => param.name === name) ?? segment);
            }),
          input: route.input,
          body: route.body,
        },
      ]),
    ),
  };
}

function refsIn(value: unknown): string[] {
  if (typeof value !== "object" || value === null) return [];
  const type = value as TypeRef;
  if (type.kind === "ref") return [type.id];
  return Object.values(value).flatMap(refsIn);
}

const names = (fields: InputField[]) => fields.map((field) => field.name);

it("has Go and TS versions of every case except the Go type table", () => {
  const cases = [...new Set(files.map((file) => file.split(".")[0]))];
  expect(files.length).toBeGreaterThan(0);
  expect(cases.filter((name) => !files.includes(`${name}.go.json`))).toEqual([]);
  expect(cases.filter((name) => !files.includes(`${name}.ts.json`))).toEqual(["type-table"]);
});

it("matches the types in ir.ts", { timeout: 30_000 }, () => {
  expect(check(Object.fromEntries(files.map((file) => [file, typed(text(file))])))).toEqual([]);
});

it("has examples of validators that match the types in ir.ts", { timeout: 30_000 }, () => {
  const folder = join(dir, "validators");
  const sources = readdirSync(folder).map((file) => {
    const { validators } = JSON.parse(readFileSync(join(folder, file), "utf8"));
    const code = `import type { Validators } from "../../../src/codegen/ir";\nexport const validators: Validators = ${JSON.stringify(validators)};`;
    return [`validators-${file}`, code];
  });
  expect(sources).toHaveLength(3);
  expect(check(Object.fromEntries(sources))).toEqual([]);
});

it("rejects a fixture that does not match the types", { timeout: 30_000 }, () => {
  const fixture = load("get-by-id.go.json");
  const typo = JSON.stringify(fixture).replace(`"kind":"time"`, `"kind":"tiem"`);
  const extra = JSON.stringify({ ...fixture, manifest: { ...fixture.manifest, runtime: "go" } });
  const errors = check({ typo: typed(typo), extra: typed(extra) });
  expect(errors.some((error) => error.includes("typo.check.ts"))).toBe(true);
  expect(errors.some((error) => error.includes("extra.check.ts"))).toBe(true);
});

describe.each(files)("%s", (file) => {
  const { scan, manifest } = load(file);
  const runtime = file.split(".")[1];

  it("has a manifest that matches the scan", () => {
    expect(manifest).toEqual(manifestOf(scan, manifest));
  });

  it("has consistent routes", () => {
    expect(scan.routes).toHaveLength(1);
    for (const route of scan.routes) {
      expect(route.runtime).toBe(runtime);
      expect(route.go !== undefined).toBe(runtime === "go");
      expect(route.ts !== undefined).toBe(runtime === "ts");
      if (route.ts) {
        const { schemas } = route.ts;
        expect(schemas.params !== undefined).toBe(route.params.length > 0);
        expect(schemas.body !== undefined).toBe(route.body);
        expect(schemas.query !== undefined).toBe(route.input === "query");
        expect(schemas.form !== undefined).toBe(route.input === "form");
      }
      if (route.go) {
        const { request } = route.go;
        if (request.kind !== "request") {
          expect(request.kind).toBe("empty");
          expect([route.params, route.input, route.body]).toEqual([[], "none", false]);
          continue;
        }
        expect(names(request.path)).toEqual(route.params.map((param) => param.name));
        expect(request.query.length > 0).toBe(route.input === "query");
        expect(request.form.length > 0).toBe(route.input === "form");
        expect(request.body !== null).toBe(route.body);
      }
    }
  });

  it("defines exactly the types that are referenced", () => {
    const used = new Set<string>();
    const visit = (ids: string[]) => {
      for (const id of ids) {
        if (used.has(id)) continue;
        used.add(id);
        visit(refsIn(scan.types[id]));
      }
    };
    visit(refsIn(scan.routes));
    expect(Object.keys(scan.types).sort()).toEqual([...used].sort());
    for (const [id, def] of Object.entries(scan.types)) {
      expect(id.startsWith(`${def.package}.${def.name}`)).toBe(true);
      expect(id.endsWith("]") && !id.endsWith(def.name)).toBe(def.typeArgs !== undefined);
    }
  });

  it("points at real source lines", () => {
    const app = join(dir, String(runtime));
    const lineAt = ({ file, line }: { file: string; line: number }) =>
      readFileSync(join(app, file), "utf8").split("\n")[line - 1] ?? "";
    for (const route of scan.routes) {
      expect(lineAt(route.source)).toMatch(new RegExp(`^(func|export const) ${route.method}\\b`));
      for (const error of route.go?.errors ?? []) expect(lineAt(error.source)).toContain(`"${error.code}"`);
      for (const [option, schema] of Object.entries(route.ts?.schemas ?? {})) {
        expect(lineAt({ file: route.source.file, line: schema.line })).toContain(`${option}:`);
      }
    }
    for (const diagnostic of scan.diagnostics) expect(lineAt(diagnostic)).not.toBe("");
    for (const folder of scan.watch) expect(existsSync(join(app, folder))).toBe(true);
  });
});

it.each(files.filter((file) => file.endsWith(".ts.json")))("%s has the same manifest as its Go version", (file) => {
  expect(load(file).manifest).toEqual(load(file.replace(".ts.json", ".go.json")).manifest);
});
