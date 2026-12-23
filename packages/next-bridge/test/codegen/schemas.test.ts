import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { generate } from "../../src/codegen/index";
import type { ScanResult } from "../../src/codegen/ir";
import { removeTemporaryFolders, temporaryFolder } from "./helpers";

afterAll(removeTemporaryFolders);

const route = "app/api/x/route.ts";
const zod = `import { z } from "zod";\n`;
const schema = `${zod}export const body = z.object({});\n`;
/** A route with the schema `body` from `specifier`. */
const importing = (specifier: string) =>
  `import { defineHandler } from "next-go-bridge/server";
import { body } from ${JSON.stringify(specifier)};
export const POST = defineHandler({ body, handler: async function send() {} });
`;

async function createApp(files: Record<string, string>): Promise<string> {
  const root = await temporaryFolder();
  await write(root, { "node_modules/zod/index.js": "", "node_modules/@acme/schemas/index.js": "", ...files });
  return root;
}

async function write(root: string, files: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
}

const readValidators = (root: string) => readFile(join(root, ".next-bridge/generated/manifest.validators.ts"), "utf8");

/** Generates an app whose only route imports `specifier`. Returns the reason why the schema is not used, or "". */
async function reasonFor(specifier: string, files: Record<string, string>): Promise<string> {
  const root = await createApp({ [route]: importing(specifier), ...files });
  const { diagnostics } = await generate({ root });
  const text = await readValidators(root);
  if (diagnostics.length === 0) {
    expect(text).toContain(`"x.send": { runtime: "ts", body: schema1 }`);
    return "";
  }
  expect(diagnostics).toMatchObject([{ severity: "info", code: "server-only-schema", file: route, line: 3 }]);
  expect(diagnostics[0]!.hint).not.toBe("");
  expect(text).toContain("operations: {}");
  expect(text).not.toContain("schema1");
  return /^The browser does not check "body" of send, because (.*)\.$/.exec(diagnostics[0]!.message)![1]!;
}

describe("finding files", () => {
  const paths = (options: object) => JSON.stringify({ compilerOptions: options });

  it.each<[string, string, Record<string, string>]>([
    ["a relative path", "./schema", { "app/api/x/schema.ts": schema }],
    ["another folder", "../../../lib/s", { "lib/s.tsx": schema }],
    ["an extension", "./schema.ts", { "app/api/x/schema.ts": schema }],
    ["the extension of the output", "./schema.js", { "app/api/x/schema.ts": schema }],
    ["a name with a dot", "./user.schema", { "app/api/x/user.schema.ts": schema }],
    ["an index file", "./schemas", { "app/api/x/schemas/index.ts": schema }],
    ["the own folder", ".", { "app/api/x/index.ts": schema }],
    ["a package", "@acme/schemas/user", {}],
    ["an alias", "@/lib/s", { "tsconfig.json": paths({ paths: { "@/*": ["./*"] } }), "lib/s.ts": schema }],
    ["an exact alias", "schemas", { "tsconfig.json": paths({ paths: { schemas: ["./lib/s.ts"] } }), "lib/s.ts": schema }],
    [
      "the second path of an alias",
      "@/s",
      { "tsconfig.json": paths({ paths: { "@/*": ["./none/*", "./lib/*"] } }), "lib/s.ts": schema },
    ],
    ["a base folder", "lib/s", { "tsconfig.json": paths({ baseUrl: "." }), "lib/s.ts": schema }],
    [
      "an alias below the base folder",
      "@/s",
      { "tsconfig.json": paths({ baseUrl: "./lib", paths: { "@/*": ["*"] } }), "lib/s.ts": schema },
    ],
    [
      "a tsconfig.json with comments and trailing commas",
      "@/s",
      { "tsconfig.json": `// a\n{ /* b */ "compilerOptions": { "paths": { "@/*": ["./lib/*",], }, }, }`, "lib/s.ts": schema },
    ],
    [
      "a tsconfig.json that extends another one",
      "@/s",
      {
        "tsconfig.json": `{ "extends": "./config/base", "compilerOptions": { "strict": true } }`,
        "config/base.json": `{ "extends": ["./paths.json"] }`,
        "config/paths.json": paths({ paths: { "@/*": ["../lib/*"] } }),
        "lib/s.ts": schema,
      },
    ],
    [
      "a tsconfig.json that extends a package",
      "@/s",
      {
        "tsconfig.json": `{ "extends": "@acme/config/base" }`,
        "node_modules/@acme/config/base.json": paths({ paths: { "@/*": ["${configDir}/lib/*"] } }),
        "lib/s.ts": schema,
      },
    ],
  ])("supports %s", async (_, specifier, files) => {
    expect(await reasonFor(specifier, files)).toBe("");
  });

  it("supports src/app", async () => {
    const root = await createApp({ "src/app/api/x/route.ts": importing("./schema"), "src/app/api/x/schema.ts": schema });
    expect((await generate({ root })).diagnostics).toEqual([]);
    expect(await readValidators(root)).toContain('import { body as schema1 } from "../../src/app/api/x/schema";');
  });

  it.each<[string, string, Record<string, string>]>([
    ["a missing file", "./schema", {}],
    ["a file with only types", "./schema", { "app/api/x/schema.d.ts": schema }],
    ["an unknown alias", "@/lib/s", { "lib/s.ts": schema }],
    ["an alias without a file", "@/lib/s", { "tsconfig.json": paths({ paths: { "@/*": ["./*"] } }) }],
    ["a missing package", "missing", {}],
    ["a broken tsconfig.json", "@/s", { "tsconfig.json": `{ "compilerOptions": `, "s.ts": schema }],
    ["a tsconfig.json that extends itself", "@/s", { "tsconfig.json": `{ "extends": "./tsconfig.json" }` }],
    ["a folder with its own package.json", "./s", { "app/api/x/s/index.ts": schema, "app/api/x/s/package.json": "{}" }],
  ])("does not use %s", async (_, specifier, files) => {
    expect(await reasonFor(specifier, files)).toBe(`${route} imports "${specifier}", which was not found`);
  });
});

it("reads the tsconfig.json that Next uses", async () => {
  const root = await createApp({
    [route]: importing("@/s"),
    "lib/s.ts": schema,
    "tsconfig.app.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./lib/*"] } } }),
  });
  expect((await generate({ root })).diagnostics).toHaveLength(1);
  expect((await generate({ root, tsconfigPath: "tsconfig.app.json" })).diagnostics).toEqual([]);
});

describe("code for the server", () => {
  it.each([
    ["server-only", `import "server-only";`],
    ["next/headers", `import { cookies } from "next/headers";`],
    ["next/headers.js", `import { cookies } from "next/headers.js";`],
    ["next/server", `import * as server from "next/server";`],
    ["next/cache", `export { revalidateTag } from "next/cache";`],
    ["next-go-bridge/server", `export * from "next-go-bridge/server";`],
    ["next-go-bridge/client/server", `import x from "next-go-bridge/client/server";`],
    ["fs", `const fs = require("fs");`],
    ["node:crypto", `const load = () => import("node:crypto");`],
    ["fs/promises", `import fs = require("fs/promises");`],
    ["fs", `const fs = require?.("fs");`],
    ["fs", `namespace Files { const fs = require("fs"); }`],
    ["react-dom/server", `import { renderToString } from "react-dom/server";`],
    ["next/og", `import { ImageResponse } from "next/og";`],
    ["next-go-bridge/config", `import { withNextBridge } from "next-go-bridge/config";`],
    ["../y/route", `import { GET } from "../y/route";`],
    ["./route", `import { POST } from "./route";`],
  ])("does not use a file that imports %s", async (specifier, line) => {
    const files = { "app/api/x/schema.ts": `${line}\n${schema}`, "app/api/y/route.ts": "export const GET = 1;" };
    const reason = await reasonFor("./schema", files);
    const suffix = specifier.endsWith("/route") ? ", which is a route file" : "";
    expect(reason).toBe(`app/api/x/schema.ts imports "${specifier}"${suffix}`);
  });

  it.each([
    ["at the top", `"use server";\n${schema}`, `has the directive "use server"`],
    ["in a function", `${schema}export async function save() { "use server"; }`, `has the directive "use server"`],
    ["for a cache", `${schema}export async function load() { "use cache: remote"; }`, `has the directive "use cache: remote"`],
    ["a dynamic path", `${schema}export const load = (name) => import(name);`, "has an import whose path is not a string"],
    ["a syntax error", `export const body = (`, "could not be read"],
    ["a folder of imports", `${schema}const all = require.context("./", true);`, "has an import whose path is not a string"],
    ["a file of its own", `${schema}new Worker(new URL("./w.ts", import.meta.url));`, `uses "import.meta"`],
    ["a variable of the server", `${schema}const url = process.env.DATABASE_URL;`, `uses "process"`],
    ["an optional variable", `${schema}const url = process?.env?.DATABASE_URL;`, `uses "process"`],
    ["a computed variable", `${schema}const url = process.env[name];`, `uses "process"`],
    ["a computed public variable", `${schema}const url = process.env["NEXT_PUBLIC_A"];`, `uses "process"`],
    ["all variables", `${schema}const { DATABASE_URL } = process.env;`, `uses "process"`],
    ["the process", `${schema}const { env } = process;`, `uses "process"`],
    ["the process as an argument", `${schema}read(process);`, `uses "process"`],
    ["the global process", `${schema}const url = globalThis.process.env.DATABASE_URL;`, `uses "process"`],
  ])("does not use a file with %s", async (_, code, reason) => {
    expect(await reasonFor("./schema", { "app/api/x/schema.ts": code })).toBe(`app/api/x/schema.ts ${reason}`);
  });

  it("does not use a schema from a module for the server or another route", async () => {
    expect(await reasonFor("next/server", {})).toBe(`${route} imports "next/server"`);
    expect(await reasonFor("../y/route", { "app/api/y/route.ts": schema })).toBe(
      `${route} imports "../y/route", which is a route file`,
    );
  });

  it("follows imports and re-exports, also in a circle", async () => {
    const files = {
      "app/api/x/schema.ts": `export { body } from "../../../lib";`,
      "lib/index.ts": `export * from "./a"; import data from "./data.json";`,
      "lib/data.json": "{}",
      "lib/a.ts": `import "./b"; ${schema}`,
      "lib/b.ts": `import "./a"; import "./c";`,
      "lib/c.ts": "",
    };
    expect(await reasonFor("./schema", files)).toBe("");
    expect(await reasonFor("./schema", { ...files, "lib/c.ts": `import "node:fs";` })).toBe('lib/c.ts imports "node:fs"');
  });

  it("ignores imports of types, and what packages import", async () => {
    const types = `import type { A } from "next/server"; export type { B } from "./route"; type C = import("node:fs").Stats;`;
    const inline = `import { type D } from "next/server";`;
    const files = { "node_modules/zod/index.js": `import "node:fs";`, "app/api/x/schema.ts": types + inline + schema };
    expect(await reasonFor("./schema", files)).toBe("");
    const tsconfig = JSON.stringify({ compilerOptions: { verbatimModuleSyntax: true } });
    expect(await reasonFor("./schema", { ...files, "tsconfig.json": tsconfig })).toBe('app/api/x/schema.ts imports "next/server"');
  });

  it("uses a file with variables that are the same in the browser, or with another process", async () => {
    const code = `${zod}
      const limit = Number(process.env.NEXT_PUBLIC_LIMIT);
      const isDev = process.env.NODE_ENV === "development";
      export const body = z.object({ process: z.string() }).refine((body) => body.process.length < limit || isDev);`;
    expect(await reasonFor("./schema", { "app/api/x/schema.ts": code })).toBe("");
  });

  it("follows a package of the workspace, but not an installed one", async () => {
    const root = await createApp({
      "web/app/api/x/route.ts": importing("@acme/shared"),
      "packages/shared/package.json": JSON.stringify({ name: "@acme/shared", exports: { ".": "./src/index.ts" } }),
      "packages/shared/src/index.ts": `export { body } from "./body"; export * from "./db";`,
      "packages/shared/src/body.ts": schema,
      "packages/shared/src/db.ts": `import "server-only";`,
      "node_modules/server-only/index.js": "",
      "node_modules/.pnpm/a@1/node_modules/a/index.js": `require("fs");`,
    });
    const web = join(root, "web");
    await mkdir(join(web, "node_modules/@acme"), { recursive: true });
    await symlink(join(root, "packages/shared"), join(web, "node_modules/@acme/shared"));
    await symlink(join(root, "node_modules/.pnpm/a@1/node_modules/a"), join(web, "node_modules/a"));
    const messages = async () => (await generate({ root: web })).diagnostics.map(({ message }) => message.replace(/^.* because /, ""));
    expect(await messages()).toEqual(['../packages/shared/src/db.ts imports "server-only".']);
    await write(root, { "packages/shared/src/db.ts": "" });
    expect(await messages()).toEqual([]);
    expect(await readValidators(web)).toContain('import { body as schema1 } from "@acme/shared";');

    await write(root, { "web/app/api/x/route.ts": importing("@acme/shared/other") });
    expect(await messages()).toEqual([
      'app/api/x/route.ts imports "@acme/shared/other", a local package whose file could not be found with require.resolve().',
    ]);
    await write(root, { "web/app/api/x/route.ts": importing("a") });
    expect(await messages()).toEqual([]);
  });

  it("uses a file called route.ts outside of the app folder", async () => {
    expect(await reasonFor("../../../lib/route", { "lib/route.ts": schema })).toBe("");
  });
});

describe("diagnostics", () => {
  it("reports inline schemas once for each operation, and still uses the imported ones", async () => {
    const root = await createApp({
      "app/api/x/[id]/route.ts": `import { defineHandler } from "next-go-bridge/server";
${zod}import { body } from "./schema";
export const PUT = defineHandler({
  params: z.object({ id: z.string() }),
  query: z.object({}),
  body,
  handler: async function update() {},
});
export const GET = defineHandler({ params: z.object({ id: z.string() }), handler: async function read() {} });
`,
      "app/api/x/[id]/schema.ts": schema,
    });
    const { diagnostics } = await generate({ root });
    expect(diagnostics).toEqual([
      {
        ...{ severity: "info", code: "inline-schema", file: "app/api/x/[id]/route.ts", line: 5 },
        message: 'The browser does not check "params" and "query" of update, because the schemas are written in the route file.',
        hint: `Move the schemas to a file without server code, such as schema.ts next to the route:
  export const updateParams = ...;
  export const updateQuery = ...;
Then import them in the route:
  import { updateParams, updateQuery } from "./schema";`,
      },
      expect.objectContaining({ code: "inline-schema", line: 10 }),
    ]);
    expect(await readValidators(root)).toContain(`"x.update": { runtime: "ts", body: schema1 }`);
  });

  it("reports a problem once for the options that have it", async () => {
    const root = await createApp({
      "app/api/x/[id]/route.ts": `import { defineHandler } from "next-go-bridge/server";
import * as s from "./schema";
export const PUT = defineHandler({ params: s.a, query: s.b, body: s.c, handler: async function update() {} });`,
      "app/api/x/[id]/schema.ts": `import "server-only";`,
    });
    const { diagnostics } = await generate({ root });
    expect(diagnostics.map(({ message }) => message)).toEqual([
      'The browser does not check "params", "query" and "body" of update, because app/api/x/[id]/schema.ts imports "server-only".',
    ]);
  });
});

it("notices a change in a schema file without a new scan, and names the files that matter", async () => {
  const root = await createApp({ [route]: importing("./schema"), "app/api/x/schema.ts": `import "./more";\n${schema}` });
  const scans = new Map<string, ScanResult>();
  const schemaFiles = new Set<string>();
  const update = async () => {
    const { diagnostics } = await generate({ root, scans, schemaFiles });
    return diagnostics.map(({ message }) => message.replace(/^.* because /, ""));
  };
  expect(await update()).toEqual(['app/api/x/schema.ts imports "./more", which was not found.']);
  expect([...schemaFiles]).toEqual(
    expect.arrayContaining(["tsconfig.json", "app/api/x/schema.ts", "app/api/x/more.ts", "app/api/x/more/index.ts"].map((file) => join(root, file))),
  );

  await write(root, { "app/api/x/more.ts": "" });
  expect(await update()).toEqual([]);
  expect([...schemaFiles].sort()).toEqual(
    // A .tsx file would be used instead, if there was one.
    ["app/api/x/more.ts", "app/api/x/more.tsx", "app/api/x/schema.ts", "app/api/x/schema.tsx", "tsconfig.json"].map((file) => join(root, file)),
  );
  expect(await readValidators(root)).toContain("schema1");

  await write(root, { "app/api/x/more.ts": `import "fs";` });
  expect(await update()).toEqual(['app/api/x/more.ts imports "fs".']);
  expect(await readValidators(root)).not.toContain("schema1");
});
