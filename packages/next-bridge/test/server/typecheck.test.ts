import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test, vi } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

// These tests run the type checker, which is slow while other tests use the CPU.
vi.setConfig({ testTimeout: 60_000 });

/** Type-checks `roots`. `virtual` adds files or replaces the content of existing ones. */
function check(roots: string[], virtual: Record<string, string> = {}): string[] {
  const { config } = ts.readConfigFile(join(here, "../../tsconfig.json"), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent({ ...config, include: [], files: ["x.ts"] }, ts.sys, join(here, "../.."));
  const host = ts.createCompilerHost(options);
  const files = new Map(Object.entries(virtual).map(([name, text]) => [join(here, name), text]));
  const { readFile, fileExists, getSourceFile } = host;
  host.readFile = (file) => files.get(file) ?? readFile(file);
  host.fileExists = (file) => files.has(file) || fileExists(file);
  // Otherwise files in a virtual folder are not even looked for.
  host.directoryExists = () => true;
  host.getSourceFile = (file, version, ...rest) => {
    const text = files.get(file);
    return text === undefined ? getSourceFile(file, version, ...rest) : ts.createSourceFile(file, text, version);
  };
  const program = ts.createProgram(roots.map((file) => join(here, file)), options, host);
  return ts.getPreEmitDiagnostics(program).map((d) => `TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
}

test("handlers that call each other need one explicit return type", () => {
  const roots = ["circular/explicit-a.ts", "circular/explicit-b.ts"];
  expect(check(roots)).toEqual([]);

  const source = ts.sys.readFile(join(here, "circular/explicit-a.ts")) ?? "";
  const inferred = source.replace(/\): Promise<\{.*?\}> \{/, ") {");
  expect(inferred).not.toBe(source);
  const errors = check(roots, { "circular/explicit-a.ts": inferred }).join("\n");
  // 'GET' implicitly has type 'any' because it is referenced in its own initializer.
  expect(errors).toContain("TS7022");
});

test("the validator that Next.js generates accepts the result of defineHandler", () => {
  const typegen = createRequire(import.meta.url)("next/dist/server/lib/router-utils/typegen.js");
  const route = "/api/[id]/[[...slug]]";
  const manifest = {
    ...{ appRoutes: {}, pageRoutes: {}, layoutRoutes: {}, redirectRoutes: {}, rewriteRoutes: {} },
    appRouteHandlerRoutes: {
      [route]: { path: "route.ts", groups: { id: { repeat: false, optional: false }, slug: { repeat: true, optional: true } } },
    },
    appPagePaths: new Set(),
    layoutPaths: new Set(),
    pagesRouterPagePaths: new Set(),
    pageApiRoutes: new Set(),
    appRouteHandlers: new Set(["./route.ts"]),
    filePathToRoute: new Map([["./route.ts", route]]),
  };
  const handler = `
    import { z } from "zod";
    import { defineHandler } from "../../../src/server/index";
    const params = z.object({ id: z.enum(["a", "b"]), slug: z.array(z.string()).optional() });
    const body = z.object({ title: z.string() });
    export const GET = defineHandler({ params, handler: async function read({ params }) { return params; } });
    export const POST = defineHandler({ params, body, handler: async function create({ body }) { return body; } });
    export const DELETE = defineHandler({ handler: async function remove() {} });
  `;
  const files = (source: string) => ({
    "next/routes.d.ts": typegen.generateRouteTypesFile(manifest),
    "next/validator.ts": typegen.generateValidatorFile(manifest),
    "next/route.ts": source,
  });
  expect(check(["next/validator.ts"], files(handler))).toEqual([]);
  // Proves that the validator looks at this route at all.
  expect(check(["next/validator.ts"], files("export const GET = () => 1;")).join("\n")).toContain("TS2344");
});
