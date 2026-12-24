import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Diagnostic } from "../../../src/codegen/ir";
import { type ReadTypeScriptResult, readTypeScript } from "../../../src/codegen/openapi/read-typescript";
import type { ApiSchemas, JsonSchema, OperationSchemas } from "../../../src/codegen/openapi/types";
import { findRouteFiles, scanTs } from "../../../src/codegen/scan-ts";
import { packageRoot, temporaryFolder, writeTsconfig } from "../helpers";

const installed = (name: string) => join(packageRoot, "node_modules", name);

/** The alias `typescript-7` in devDependencies, or the folder in TYPESCRIPT_7. */
const typescript7 = [installed("typescript-7"), process.env.TYPESCRIPT_7].find((folder) => folder && existsSync(folder));

const missing =
  "TypeScript 7.1 is not tested: add the alias typescript-7 to devDependencies, or set TYPESCRIPT_7 to the folder of the package";
// Without this, CI would not notice that a version is no longer tested.
if (!typescript7 && process.env.CI) throw new Error(missing);
if (!typescript7) console.warn(missing);

const versionOf = (folder: string): string => JSON.parse(readFileSync(join(folder, "package.json"), "utf8")).version;

/** The versions of TypeScript to test, with the folders of their packages. */
export const compilers = [installed("typescript"), installed("typescript-6"), typescript7]
  .filter((folder) => folder !== undefined)
  .map((folder) => ({ version: versionOf(folder), folder }));

export const skippedCompilers = typescript7 ? [] : [missing];

/** An app with these files, whose `typescript` is the package in `compiler`. */
export async function createApp(files: Record<string, string>, compiler?: string): Promise<string> {
  const root = join(await temporaryFolder(), "app");
  await mkdir(join(root, "node_modules/@types"), { recursive: true });
  const packages = ["next", "react", "zod", "valibot", "server-only", "@standard-schema", "@types/node", "@types/react"];
  await Promise.all(packages.map((name) => symlink(installed(name), join(root, "node_modules", name))));
  if (compiler) await symlink(compiler, join(root, "node_modules/typescript"));
  // Like an installed package, its files are in node_modules.
  await cp(join(packageRoot, "src"), join(root, "node_modules/next-go-bridge"), { recursive: true });
  await configure(root);
  await addFiles(root, files);
  return root;
}

export const configure = (root: string, options: Record<string, unknown> = {}) =>
  writeTsconfig(root, { paths: { "@/*": ["./*"], "next-go-bridge/*": ["./node_modules/next-go-bridge/*/index.ts"] }, ...options });

export async function addFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  }
}

/** Scans the app, and reads its types. */
export async function read(root: string, tsconfigPath?: string): Promise<ReadTypeScriptResult> {
  const { routes, diagnostics } = await scanTs(root, (await findRouteFiles(root)).ts);
  if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics));
  return readTypeScript({ root, routes, tsconfigPath });
}

export async function readSchemas(root: string): Promise<ApiSchemas> {
  const { schemas, diagnostics } = await read(root);
  if (!schemas) throw new Error(diagnostics.map(formatDiagnostic).join("\n"));
  return schemas;
}

export const formatDiagnostic = ({ file, line, message }: Diagnostic) => `${file}:${line} ${message}`;

export const toJson = ({ operations, named, warnings }: ApiSchemas) => ({
  operations: Object.fromEntries(operations),
  named: Object.fromEntries(named),
  warnings,
});

/** The handler of `/api/test`, whose code can use everything from the SDK, zod, and valibot. */
export const route = (code: string) => `
import * as v from "valibot";
import { z } from "zod";
import { defineError, defineFile, defineHandler, defineStream, type Jsonify } from "next-go-bridge/server";
void [v, z, defineError, defineFile, defineHandler, defineStream, null! as Jsonify<string>];
${code}`;

export const testRoute = "app/api/test/route.ts";

/** One handler for each type, which returns it. The id of its operation is the key with "t." before it. */
export function returning(types: Record<string, string>, declarations = ""): Record<string, string> {
  const files = Object.entries(types).map(([name, type]) => [
    `app/api/t/${name}/route.ts`,
    `import type { Jsonify } from "next-go-bridge/server";
import { defineHandler } from "next-go-bridge/server";
import type * as T from "@/lib/types";
export type Unused = [T.Unused, Jsonify<string>];
export const GET = defineHandler({ handler: async function get(): Promise<${type}> { throw new Error(); } });
`,
  ]);
  return { "lib/types.ts": `export type Unused = 1;\n${declarations}`, ...Object.fromEntries(files) };
}

/** Puts named types in place of the references to them. A type inside itself becomes "recursive". */
export function inline(schema: unknown, { named }: ApiSchemas, parents: string[] = []): unknown {
  if (Array.isArray(schema)) return schema.map((item) => inline(item, { named } as ApiSchemas, parents));
  if (typeof schema !== "object" || schema === null) return schema;
  const { $ref, ...rest } = schema as JsonSchema;
  if (typeof $ref === "string") {
    if (parents.includes($ref)) return "recursive";
    const target = named.get($ref);
    if (!target) throw new Error(`${$ref} does not exist`);
    return { ...(inline(target.schema, { named } as ApiSchemas, [...parents, $ref]) as object), ...rest };
  }
  return Object.fromEntries(Object.entries(schema).map(([key, value]) => [key, inline(value, { named } as ApiSchemas, parents)]));
}

export const operation = (schemas: ApiSchemas, id: string): OperationSchemas => {
  const found = schemas.operations.get(id);
  if (!found) throw new Error(`There is no operation ${id}, only ${[...schemas.operations.keys()].join(", ")}`);
  return found;
};

export const requireFromTests = createRequire(import.meta.url);

/** Checks a value against the keywords that the converter writes. Throws for any other. */
export function accepts(schema: JsonSchema, value: unknown, schemas: ApiSchemas): boolean {
  const check = (inner: unknown, item: unknown) => accepts(inner as JsonSchema, item, schemas);
  const typeOf = (item: unknown) => (item === null ? "null" : Array.isArray(item) ? "array" : typeof item);
  const isObject = typeOf(value) === "object";
  const rules: Record<string, (argument: any) => boolean> = {
    $ref: (key: string) => {
      const target = schemas.named.get(key);
      if (!target) throw new Error(`${key} does not exist`);
      return check(target.schema, value);
    },
    description: () => true,
    format: (format: string) => format !== "date-time" || typeof value !== "string" || !Number.isNaN(Date.parse(value)),
    type: (type: string | string[]) => [type].flat().includes(typeOf(value)),
    enum: (values: unknown[]) => values.includes(value),
    anyOf: (members: unknown[]) => members.some((member) => check(member, value)),
    not: (inner: unknown) => !check(inner, value),
    properties: (properties: Record<string, unknown>) =>
      !isObject || Object.entries(value as object).every(([name, item]) => !Object.hasOwn(properties, name) || check(properties[name], item)),
    required: (names: string[]) => !isObject || names.every((name) => Object.hasOwn(value as object, name)),
    additionalProperties: (inner: unknown) =>
      !isObject ||
      Object.entries(value as object).every(([name, item]) => Object.hasOwn((schema.properties as object) ?? {}, name) || check(inner, item)),
    prefixItems: (items: unknown[]) => !Array.isArray(value) || value.slice(0, items.length).every((item, index) => check(items[index], item)),
    items: (inner: unknown) =>
      !Array.isArray(value) || value.slice(((schema.prefixItems as unknown[]) ?? []).length).every((item) => check(inner, item)),
    minItems: (count: number) => !Array.isArray(value) || value.length >= count,
    maxItems: (count: number) => !Array.isArray(value) || value.length <= count,
  };
  return Object.entries(schema).every(([keyword, argument]) => {
    if (!Object.hasOwn(rules, keyword)) throw new Error(`Unknown keyword ${keyword}`);
    return rules[keyword]!(argument);
  });
}
