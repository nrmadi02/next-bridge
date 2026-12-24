import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ScanResult } from "../../src/codegen/ir";
import { findRouteFiles, scanTs, scanTsSource } from "../../src/codegen/scan-ts";

const fixtures = join(import.meta.dirname, "../fixtures/ir");
const file = "app/api/post/route.ts";
const sdk = `import { defineHandler } from "next-go-bridge/server";`;

/** Scans lines of code that follow the SDK import, so the first one is line 2. */
const scan = (...lines: string[]) => scanTsSource(file, [sdk, ...lines].join("\n"));

function route(...lines: string[]) {
  const { routes, diagnostics } = scan(...lines);
  expect(diagnostics).toEqual([]);
  expect(routes).toHaveLength(1);
  return routes[0]!;
}

function problem(...lines: string[]) {
  const { routes, diagnostics } = scan(...lines);
  expect(routes).toEqual([]);
  expect(diagnostics).toHaveLength(1);
  const diagnostic = diagnostics[0]!;
  expect(diagnostic).toMatchObject({ severity: "error", file });
  expect(diagnostic.message).not.toBe("");
  expect(diagnostic.hint).not.toBe("");
  return diagnostic;
}

const nothing = { routes: [], diagnostics: [] };

describe("fixtures", () => {
  const app = join(fixtures, "ts");
  const expected = readdirSync(fixtures)
    .filter((name) => name.endsWith(".ts.json"))
    .map((name) => (JSON.parse(readFileSync(join(fixtures, name), "utf8")) as { scan: ScanResult }).scan);

  it.each(expected.map((result) => [result.routes[0]!.source.file, result] as const))("scans %s", async (name, result) => {
    expect(await scanTs(app, [name])).toEqual(result);
  });

  it("scans the whole app, in the order of the given files", async () => {
    const { ts, go } = await findRouteFiles(app);
    expect(go).toEqual([]);
    expect([...ts].sort()).toEqual(expected.map((result) => result.routes[0]!.source.file).sort());
    const result = await scanTs(app, ts);
    expect(result.diagnostics).toEqual([]);
    expect(result.routes.map((route) => route.source.file)).toEqual(ts);
  });
});

describe("recognizing the SDK", () => {
  it.each([
    ["a named import", `import { defineHandler } from "next-go-bridge/server";`, "defineHandler"],
    ["an alias", `import { defineHandler as h } from "next-go-bridge/server";`, "h"],
    ["a string name", `import { "defineHandler" as h } from "next-go-bridge/server";`, "h"],
    ["a namespace import", `import * as bridge from "next-go-bridge/server";`, "bridge.defineHandler"],
    ["a computed member", `import * as bridge from "next-go-bridge/server";`, `bridge["defineHandler"]`],
  ])("supports %s", (_, line, builder) => {
    const result = scanTsSource(file, `${line}\nexport const GET = ${builder}({ handler: function list() {} });`);
    expect(result.diagnostics).toEqual([]);
    expect(result.routes).toMatchObject([{ name: "list", source: { file, line: 2 } }]);
  });

  it.each([
    ["a handler without the SDK", `export async function GET() { return new Response(); }`],
    ["a file that only mentions the SDK", `// next-go-bridge/server\nexport const GET = defineHandler({});`],
    ["the same name from another package", `import { defineHandler } from "other"; // next-go-bridge/server\nexport const GET = defineHandler({});`],
    ["other SDK imports", `import { defineError } from "next-go-bridge/server";\nconst E = defineError("A", 409);\nexport function GET() { throw E.new(); }`],
    ["a type-only import", `import type { defineHandler } from "next-go-bridge/server";\nexport const GET = make<typeof defineHandler>();`],
    ["a type-only specifier", `import { type defineHandler } from "next-go-bridge/server";\nexport const GET: typeof defineHandler = make();`],
    ["a syntax error in a file without the SDK", `export const GET = (`],
  ])("skips %s", (_, code) => {
    expect(scanTsSource(file, code)).toEqual(nothing);
  });

  it.each([
    ["a plain handler", `export async function GET() { return new Response(); }`],
    ["a non-HTTP export", `export const helper = defineHandler({ handler() {} });`],
    ["an export type", `type T = typeof defineHandler;\nexport type { T as GET };`],
    ["an inline type specifier", `type T = typeof defineHandler;\nexport { type T as GET };`],
    ["a type named like a method", `export type GET = typeof defineHandler;`],
    ["a type annotation", `export const GET: ReturnType<typeof defineHandler> = other;`],
    ["a declaration without a value", `export declare const GET: typeof defineHandler;`],
    ["a re-export from another file", `export { GET } from "./other";\nexport * from "./more";`],
    ["a property with the same name", `export function GET() { return other.defineHandler({ defineHandler: 1 }); }`],
    ["a shadowed name", `export function GET() { return items.map((defineHandler) => defineHandler.id); }`],
  ])("skips %s next to an SDK import", (_, code) => {
    expect(scan(code)).toEqual(nothing);
  });

  it("skips plain handlers but keeps the SDK ones in the same file", () => {
    const { routes, diagnostics } = scan(
      `const load = () => 1;`,
      `export function GET() { return Response.json(load()); }`,
      `export const POST = defineHandler({ handler: load });`,
      `export const DELETE = defineHandler({ handler: function remove() {} });`,
    );
    expect(diagnostics).toEqual([]);
    expect(routes.map(({ method, name, source }) => [method, name, source.line])).toEqual([
      ["POST", "load", 4],
      ["DELETE", "remove", 5],
    ]);
  });

  it("parses .tsx and TypeScript-only syntax", () => {
    const tsx = `${sdk}\nconst view = <p>hi</p>;\nexport const GET = defineHandler({ handler: function show() { return view; } });`;
    expect(scanTsSource("app/api/post/route.tsx", tsx)).toMatchObject({ routes: [{ name: "show" }], diagnostics: [] });
    expect(route(`const x = <string>y;`, `export const GET = defineHandler({ handler: function show() {} });`).name).toBe("show");
  });
});

it.each([
  ["a byte order mark and CRLF", `\uFEFF${sdk}\r\n\r\nexport const GET = defineHandler({ handler: function list() {} });`],
  ["decorators", `${sdk}\nclass A { @log run(@inject x: X) {} }\nexport const GET = defineHandler({ handler: function list() {} });`],
  ["using", `${sdk}\nfunction f() { using a = b(); }\nexport const GET = defineHandler({ handler: function list() {} });`],
])("parses %s", (_, code) => {
  expect(scanTsSource(file, code)).toMatchObject({ routes: [{ name: "list", source: { line: 3 } }], diagnostics: [] });
});

describe("export forms", () => {
  const call = `defineHandler({ handler: function list() {} })`;

  it.each([
    ["satisfies", `export const GET = ${call} satisfies Handler;`],
    ["as", `export const GET = ${call} as unknown as Handler;`],
    ["a non-null assertion", `export const GET = ${call}!;`],
    ["an angle bracket assertion", `export const GET = <Handler>${call};`],
    ["parentheses", `export const GET = ((${call}));`],
    ["type arguments", `export const GET = defineHandler<X>({ handler: function list() {} });`],
    ["assertions inside", `export const GET = defineHandler(({ handler: (function list() {} satisfies F) }) as const);`],
    ["let", `export let GET = ${call};`],
  ])("supports %s", (_, code) => {
    expect(route(code)).toMatchObject({ method: "GET", name: "list", kind: "json", source: { file, line: 2 } });
  });

  it("supports export specifiers and points at them", () => {
    const { routes, diagnostics } = scan(
      `const x = ${call};`,
      `const y = defineHandler({ handler: function create() {} });`,
      `export {`,
      `  x as GET,`,
      `  y as "POST",`,
      `};`,
    );
    expect(diagnostics).toEqual([]);
    expect(routes.map(({ method, name, source }) => [method, name, source.line])).toEqual([
      ["GET", "list", 5],
      ["POST", "create", 6],
    ]);
  });

  it("follows constants in the same file, wherever they are declared", () => {
    expect(route(`export { b as GET };`, `const b = (a as H);`, `const a = ${call};`)).toMatchObject({
      name: "list",
      source: { line: 2 },
    });
  });

  it("supports several declarations in one statement", () => {
    const { routes } = scan(`export const GET = ${call},`, `  PUT = defineHandler({ handler: function save() {} });`);
    expect(routes.map(({ method, source }) => [method, source.line])).toEqual([
      ["GET", 2],
      ["PUT", 3],
    ]);
  });
});

describe("handler names", () => {
  it.each([
    ["a named function", `function list() {}`],
    ["a named async function", `async function list({ query }) {}`],
  ])("takes the name of %s", (_, handler) => {
    expect(route(`export const GET = defineHandler({ handler: ${handler} });`).name).toBe("list");
  });

  it.each([
    ["a function", `async function list() {}`],
    ["an arrow function", `const list = async () => {};`],
    ["a function with another name", `const list = function other() {};`],
    ["a wrapped function", `const list = withLog(async () => {});`],
    ["an import", `import { list } from "./list";`],
    ["an import with an alias", `import { other as list } from "./list";`],
    ["a default import", `import list from "./list";`],
  ])("takes the identifier of %s", (_, code) => {
    expect(route(code, `export const GET = defineHandler({ handler: list });`).name).toBe("list");
  });

  it("supports shorthand and quoted keys", () => {
    expect(route(`import { handler } from "./x";`, `export const GET = defineHandler({ handler });`).name).toBe("handler");
    expect(route(`export const GET = defineHandler({ "handler": function list() {} });`).name).toBe("list");
    expect(route(`export const GET = defineHandler({ ["handler"]: function list() {} });`).name).toBe("list");
  });

  it.each([
    ["an arrow function", `handler: async () => {},`],
    ["an anonymous function", `handler: async function () {},`],
    ["method shorthand", `async handler() {},`],
  ])("reports %s as anonymous-handler", (_, handler) => {
    expect(problem(`export const GET = defineHandler({`, `  query: q,`, `  ${handler}`, `});`)).toEqual({
      severity: "error",
      code: "anonymous-handler",
      message: "The handler of GET has no name, so its operation cannot be named.",
      hint: `Write "handler: async function getPost(...) { ... }" or pass a named function. The name becomes the operation name.`,
      file,
      line: 4,
    });
  });
});

describe("invalid-handler", () => {
  it.each([
    ["a member expression", `handler: handlers.list,`],
    ["a call", `handler: withLog(function list() {}),`],
    ["an unknown identifier", `handler: missing,`],
    ["undefined", `handler: undefined,`],
    ["a type-only import", `handler: Post,`],
    ["a getter", `get handler() { return list; },`],
  ])("reports %s as the handler", (_, handler) => {
    const diagnostic = problem(`import type { Post } from "./x";`, `export const GET = defineHandler({`, `  ${handler}`, `});`);
    expect(diagnostic).toMatchObject({ code: "invalid-handler", line: 4 });
    expect(diagnostic.hint).toContain("named function");
  });

  it("reports a missing handler", () => {
    expect(problem(`export const GET = defineHandler({ query: q });`)).toMatchObject({ code: "invalid-handler", line: 2 });
  });

  it.each([
    ["no options", `defineHandler()`],
    ["two arguments", `defineHandler({ handler: function list() {} }, 1)`],
    ["options from a variable", `defineHandler(options)`],
    ["spread arguments", `defineHandler(...args)`],
  ])("reports %s", (_, call) => {
    const diagnostic = problem(`const options = {};`, `export const GET = ${call};`);
    expect(diagnostic).toMatchObject({ code: "invalid-handler", line: 3 });
    expect(diagnostic.hint).toContain("object literal");
  });

  it.each([
    ["a spread", `...shared,`],
    ["a computed key", `[key]: q,`],
  ])("reports %s in the options, because it can hide other options", (_, property) => {
    expect(
      problem(`export const GET = defineHandler({`, `  ${property}`, `  handler: function list() {},`, `});`),
    ).toMatchObject({ code: "invalid-handler", line: 3 });
  });

  it.each([
    ["a wrapper", `export const GET = withAuth(defineHandler({ handler: function list() {} }));`],
    ["a condition", `export const GET = dev ? defineHandler({ handler: function list() {} }) : other;`],
    ["an uncalled builder", `export const GET = defineHandler;`],
    ["an exported builder", `export { defineHandler as GET };`],
    ["a function", `export async function GET(request) { return defineHandler({ handler: list })(request); }`],
    ["a destructured export", `export const { GET } = { GET: defineHandler({ handler: list }) };`],
    ["a class", `export class GET { static run = defineHandler({ handler: list }); }`],
  ])("reports %s around the SDK", (_, code) => {
    const diagnostic = problem(code);
    expect(diagnostic).toMatchObject({ code: "invalid-handler", line: 2 });
    expect(diagnostic.hint).toContain("export const GET = defineHandler({ ... })");
  });

  it.each([
    ["a variable", `const inner = defineHandler({ handler: list });`, `export const GET = withAuth(inner);`],
    ["a function", `function make() { return defineHandler({ handler: list }); }`, `export const GET = make();`],
    ["a new name for the builder", `const h = defineHandler;`, `export const GET = h({ handler: list });`],
    ["a function that delegates", `const inner = defineHandler({ handler: list });`, `export function GET(r) { return inner(r); }`],
  ])("reports use of the SDK through %s", (_, before, code) => {
    expect(problem(before, code)).toMatchObject({ code: "invalid-handler", line: 3 });
  });

  it("reports use through a namespace import", () => {
    const code = `import * as b from "next-go-bridge/server";\nexport const GET = wrap(b.defineHandler({}));`;
    expect(scanTsSource(file, code).diagnostics).toMatchObject([{ code: "invalid-handler", line: 2 }]);
    const other = `import * as b from "next-go-bridge/server";\nexport const GET = wrap(b.defineError("A", 409));`;
    expect(scanTsSource(file, other)).toEqual(nothing);
  });

  it("does not loop on circular references", () => {
    expect(scan(`const a = b;`, `const b = a;`, `export { a as GET };`)).toEqual(nothing);
    expect(scan(`function a() { b(); }`, `function b() { a(); }`, `export { a as GET };`)).toEqual(nothing);
  });

  it.each(["HEAD", "OPTIONS"])("reports the unsupported method %s", (method) => {
    const diagnostic = problem(`export const ${method} = defineHandler({ handler: function list() {} });`);
    expect(diagnostic).toMatchObject({ code: "invalid-handler", line: 2 });
    expect(diagnostic.hint).toContain("GET, POST, PUT, PATCH, DELETE");
    expect(scan(`export function ${method}() {}`)).toEqual(nothing);
  });

  it("still scans the other handlers of the file", () => {
    const { routes, diagnostics } = scan(
      `export const GET = defineHandler({ handler: () => {} });`,
      `export const POST = defineHandler({ handler: function create() {} });`,
    );
    expect(diagnostics).toMatchObject([{ code: "anonymous-handler", line: 2 }]);
    expect(routes).toMatchObject([{ name: "create" }]);
  });
});

describe("invalid-source", () => {
  it("reports a syntax error", () => {
    expect(problem(`export const GET = defineHandler({`, `  handler: function list() { return 1 +; },`, `});`)).toEqual({
      severity: "error",
      code: "invalid-source",
      message: "Unexpected token",
      hint: "Fix the syntax error.",
      file,
      line: 3,
    });
  });

  it("reports duplicate exports", () => {
    expect(problem(`export const GET = 1;`, `export function GET() {}`)).toMatchObject({ code: "invalid-source", line: 3 });
  });
});

describe("defineStream", () => {
  const sdk = `import { defineHandler, defineStream } from "next-go-bridge/server";`;
  const scan = (...lines: string[]) => scanTsSource(file, [sdk, ...lines].join("\n"));
  const generator = `async function* chat() { yield 1; }`;

  it.each([
    ["a named import", `import { defineStream } from "next-go-bridge/server";`, "defineStream"],
    ["an alias", `import { defineStream as s } from "next-go-bridge/server";`, "s"],
    ["an alias with the name of the other builder", `import { defineStream as defineHandler } from "next-go-bridge/server";`, "defineHandler"],
    ["a namespace import", `import * as bridge from "next-go-bridge/server";`, "bridge.defineStream"],
    ["a computed member", `import * as bridge from "next-go-bridge/server";`, `bridge["defineStream"]`],
  ])("supports %s", (_, line, builder) => {
    const result = scanTsSource(file, `${line}\nexport const POST = ${builder}({ body: b, handler: ${generator} });`);
    expect(result.diagnostics).toEqual([]);
    expect(result.routes).toMatchObject([{ kind: "stream", method: "POST", name: "chat", body: true, source: { line: 2 } }]);
  });

  it("supports both builders in one file", () => {
    const { routes, diagnostics } = scan(
      `export const GET = defineHandler({ handler: function list() {} });`,
      `const stream = defineStream({ handler: ${generator} });`,
      `export { stream as POST };`,
    );
    expect(diagnostics).toEqual([]);
    expect(routes.map(({ kind, method, name }) => [kind, method, name])).toEqual([
      ["json", "GET", "list"],
      ["stream", "POST", "chat"],
    ]);
  });

  it.each([
    ["a declared generator", `async function* chat() {}`],
    ["a generator in a constant", `const chat = async function* () {};`],
    ["a generator behind another name", `const chat = other; async function* other() {}`],
    ["an import", `import { chat } from "./chat";`],
    ["a wrapped function", `const chat = withLog(async () => {});`],
  ])("accepts %s, or what it cannot see", (_, code) => {
    expect(scan(code, `export const GET = defineStream({ handler: chat });`)).toMatchObject({
      routes: [{ kind: "stream", name: "chat" }],
      diagnostics: [],
    });
  });

  it.each([
    ["an async function", ``, `async function chat() {}`],
    ["a generator that is not async", ``, `function* chat() {}`],
    ["a declared function", `async function chat() {}`, `chat`],
    ["an arrow function in a constant", `const chat = async () => {};`, `chat`],
    ["a function behind another name", `const chat = other as H; function other() {}`, `chat`],
  ])("reports %s", (_, code, handler) => {
    const { routes, diagnostics } = scan(code, `export const GET = defineStream({`, `  handler: ${handler},`, `});`);
    expect(routes).toEqual([]);
    expect(diagnostics).toMatchObject([{ severity: "error", code: "invalid-handler", file, line: 4 }]);
    expect(diagnostics[0]!.message).toContain("not an async generator");
    expect(diagnostics[0]!.hint).toContain("async function* chat(");
  });

  it.each([
    ["an async generator", ``, generator],
    ["a generator", ``, `function* chat() {}`],
    ["a declared generator", `async function* chat() {}`, `chat`],
  ])("reports %s in defineHandler", (_, code, handler) => {
    const { routes, diagnostics } = scan(code, `export const GET = defineHandler({`, `  handler: ${handler},`, `});`);
    expect(routes).toEqual([]);
    expect(diagnostics).toMatchObject([{ severity: "error", code: "invalid-handler", file, line: 4 }]);
    expect(diagnostics[0]!.hint).toContain("defineStream");
  });

  it.each([
    ["an anonymous generator", `handler: async function* () {}`],
    ["a generator method", `async *handler() {}`],
    ["an arrow function", `handler: async () => {}`],
  ])("reports %s as anonymous-handler", (_, handler) => {
    const { routes, diagnostics } = scan(`export const GET = defineStream({ ${handler} });`);
    expect(routes).toEqual([]);
    expect(diagnostics).toMatchObject([{ code: "anonymous-handler", line: 2 }]);
    expect(diagnostics[0]!.hint).toContain(`"handler: async function* `);
  });

  it.each([
    ["a wrapper", `export const GET = withAuth(defineStream({ handler: ${generator} }));`, "GET = defineStream({ ... })"],
    ["a variable", `const inner = defineStream({ handler: ${generator} }); export function GET(r) { return inner(r); }`, "defineStream({ ... })"],
    ["options from a variable", `export const GET = defineStream(options);`, "defineStream({ ... })"],
    ["an unsupported method", `export const HEAD = defineStream({ handler: ${generator} });`, "without defineStream"],
  ])("names defineStream in the hint for %s", (_, code, hint) => {
    const { routes, diagnostics } = scan(code);
    expect(routes).toEqual([]);
    expect(diagnostics).toMatchObject([{ code: "invalid-handler", line: 2 }]);
    expect(diagnostics[0]!.hint).toContain(hint);
    expect(diagnostics[0]!.message + diagnostics[0]!.hint).not.toContain("defineHandler");
  });
});

describe("before", () => {
  const imports = [
    `import { requireUser, allowAll as requireAdmin, default as fromDefault } from "@/lib/auth";`,
    `import requireSession from "@/lib/session";`,
    `import * as auth from "@/lib/auth";`,
    `import { defineGuard } from "next-go-bridge/server";`,
    `const local = defineGuard(async () => true);`,
    `const guards = { user: requireUser };`,
    `const { owner } = guards;`,
    `async function check() { return true as const; }`,
  ];
  const withOption = (option: string) => [...imports, `export const GET = defineHandler({`, `  ${option}`, `  handler: function list() {},`, `});`];

  it.each([
    ["an import", `before: requireUser,`, "requireUser"],
    ["an import with another name, by its real name", `before: requireAdmin,`, "allowAll"],
    ["a default import", `before: requireSession,`, "requireSession"],
    ["a default import in braces", `before: fromDefault,`, "fromDefault"],
    ["a namespace", `before: auth.requireUser,`, "auth.requireUser"],
    ["a key in quotes", `"before": auth["requireUser"],`, "auth.requireUser"],
    ["a guard in this file", `before: local,`, "local"],
    ["a property", `before: guards.user,`, "guards.user"],
    ["a destructured name", `before: owner,`, "owner"],
    ["a function in this file", `before: check,`, "check"],
    ["an assertion", `before: (requireUser as never)!,`, "requireUser"],
    ["an arrow function", `before: async () => true as const,`, "(inline)"],
    ["a function with a name", `before: async function requireUser() { return true as const; },`, "(inline)"],
    ["a method", `async before() { return true as const; },`, "(inline)"],
    ["a call", `before: defineGuard(check),`, "(inline)"],
    ["a condition", `before: flag ? requireUser : check,`, "(inline)"],
    ["a computed property", `before: guards[name],`, "(inline)"],
    ["the last of two options", `before: check, before: requireUser,`, "requireUser"],
  ])("reads %s", (_, option, guard) => {
    expect(route(...withOption(option)).guard).toBe(guard);
  });

  it("reads the shorthand", () => {
    expect(route(`import { before } from "@/lib/auth";`, ...withOption(`before,`)).guard).toBe("before");
    expect(route(`import { requireUser as before } from "@/lib/guards";`, ...withOption(`before,`)).guard).toBe("requireUser");
  });

  it("works for streams and files", () => {
    const code = `import { defineFile, defineStream } from "next-go-bridge/server"; import { requireUser } from "@/lib/auth";
      export const GET = defineStream({ before: requireUser, handler: async function* a() {} });
      export const POST = defineFile({ before: requireUser, handler: async function b() { return { body: "" }; } });`;
    expect(scanTsSource(file, code).routes.map(({ kind, guard }) => [kind, guard])).toEqual([
      ["stream", "requireUser"],
      ["file", "requireUser"],
    ]);
  });

  it("has no key without the option", () => {
    expect(route(...withOption(``))).not.toHaveProperty("guard");
  });

  // These fail when Next loads the route.
  it.each([`undefined`, `null`, `true`, `missing`, `missing.requireUser`])("reports before: %s", (value) => {
    const { line, code, message } = problem(...withOption(`before: ${value},`));
    expect({ line, code }).toEqual({ line: imports.length + 3, code: "invalid-handler" });
    expect(message).toContain(`"before"`);
  });

  it("reports a spread, which could hide a guard", () => {
    expect(problem(...withOption(`...shared,`)).code).toBe("invalid-handler");
  });
});

describe("defineFile", () => {
  const sdk = `import { defineFile } from "next-go-bridge/server";`;
  const scan = (...lines: string[]) => scanTsSource(file, [sdk, ...lines].join("\n"));
  const handler = `async function download() { return { body: "" }; }`;

  it.each([
    ["a named import", sdk, "defineFile"],
    ["an alias", `import { defineFile as f } from "next-go-bridge/server";`, "f"],
    ["a namespace import", `import * as bridge from "next-go-bridge/server";`, "bridge.defineFile"],
  ])("supports %s", (_, line, builder) => {
    const result = scanTsSource(file, `${line}\nexport const POST = ${builder}({ form: f, handler: ${handler} });`);
    expect(result.diagnostics).toEqual([]);
    expect(result.routes).toMatchObject([{ kind: "file", method: "POST", name: "download", input: "form", source: { line: 2 } }]);
  });

  it.each([
    ["an async generator", ``, `async function* download() {}`],
    ["a generator", ``, `function* download() {}`],
    ["a declared generator", `async function* download() {}`, `download`],
  ])("reports %s", (_, code, handler) => {
    const { routes, diagnostics } = scan(code, `export const GET = defineFile({`, `  handler: ${handler},`, `});`);
    expect(routes).toEqual([]);
    expect(diagnostics).toMatchObject([{ severity: "error", code: "invalid-handler", file, line: 4 }]);
    expect(diagnostics[0]!.message).toContain("cannot be used in defineFile");
    expect(diagnostics[0]!.hint).toContain("ReadableStream");
  });

  it("reports a handler without a name", () => {
    const { routes, diagnostics } = scan(`export const GET = defineFile({ handler: async () => {} });`);
    expect(routes).toEqual([]);
    expect(diagnostics).toMatchObject([{ code: "anonymous-handler", line: 2 }]);
  });

  it.each([
    ["a wrapper", `export const GET = withAuth(defineFile({ handler: ${handler} }));`, "GET = defineFile({ ... })"],
    ["options from a variable", `export const GET = defineFile(options);`, "defineFile({ ... })"],
    ["an unsupported method", `export const HEAD = defineFile({ handler: ${handler} });`, "without defineFile"],
  ])("names defineFile in the hint for %s", (_, code, hint) => {
    const { routes, diagnostics } = scan(code);
    expect(routes).toEqual([]);
    expect(diagnostics).toMatchObject([{ code: "invalid-handler", line: 2 }]);
    expect(diagnostics[0]!.hint).toContain(hint);
    expect(diagnostics[0]!.message + diagnostics[0]!.hint).not.toMatch(/defineHandler|defineStream/);
  });
});

describe("schemas", () => {
  const options = (...lines: string[]) =>
    route(
      `import def, { user as u, listQuery } from "./schema";`,
      `import * as s from "./schemas";`,
      `import type { T } from "./types";`,
      `const local = z.object({});`,
      `export const POST = defineHandler({`,
      ...lines,
      `  handler: function save() {},`,
      `});`,
    );
  const from = (specifier: string, name: string, ...members: string[]) => ({
    from: "import",
    specifier,
    export: name,
    members,
    line: 7,
  });
  const inline = { from: "inline", line: 7 };

  it.each([
    ["a named import", `listQuery`, from("./schema", "listQuery")],
    ["an alias with members", `u.update.strict`, from("./schema", "user", "update", "strict")],
    ["a quoted member", `u["update"]`, from("./schema", "user", "update")],
    ["a default import", `def`, from("./schema", "default")],
    ["a namespace import", `s.user.update`, from("./schemas", "user", "update")],
    ["an assertion", `(listQuery as any)!`, from("./schema", "listQuery")],
    ["a namespace itself", `s`, inline],
    ["a dynamic member", `u[key]`, inline],
    ["a call", `u.update.partial()`, inline],
    ["a literal", `z.object({})`, inline],
    ["a local constant", `local`, inline],
    ["a type-only import", `T`, inline],
  ])("reads %s", (_, value, schema) => {
    expect(options(`  body: ${value},`).ts?.schemas).toEqual({ body: schema });
  });

  it("points at the start of the value", () => {
    expect(options(`  body:`, `    listQuery,`).ts?.schemas.body?.line).toBe(8);
  });

  it("supports shorthand", () => {
    expect(options(`  body, listQuery,`).ts?.schemas).toEqual({ body: { from: "inline", line: 7 } });
    const shorthand = route(`import { body } from "./s";`, `export const PUT = defineHandler({ body, handler: function save() {} });`);
    expect(shorthand.ts?.schemas.body).toMatchObject({ from: "import", export: "body" });
  });

  it.each([
    ["a list", `["a", 'b']`, ["a", "b"]],
    ["an empty list", `[]`, []],
    ["assertions", `(["a" as const] satisfies string[]) as const`, ["a"]],
    ["constants of the file", `names`, ["x"]],
    ["undefined", `undefined`, undefined],
    ["an import", `listQuery`, "unknown"],
    ["a variable that can change", `changing`, "unknown"],
    ["a circular constant", `loop`, "unknown"],
    ["a constant in the list", `[name]`, "unknown"],
    ["a spread", `[...names]`, "unknown"],
    ["a hole", `["a", , "b"]`, "unknown"],
    ["a call", `Object.keys(x)`, "unknown"],
  ])("reads the option arrays from %s", (_, value, arrays) => {
    const { ts } = route(
      `import { listQuery } from "./schema";`,
      `const names = other as const, other = ["x"], loop = loop2, loop2 = loop, name = "a";`,
      `let changing = ["x"];`,
      `export const GET = defineHandler({ query: listQuery, arrays: ${value}, handler: function list() {} });`,
    );
    expect(ts?.arrays).toEqual(arrays);
  });

  it("sets input and body", () => {
    expect(options()).toMatchObject({ input: "none", body: false, ts: { schemas: {} } });
    expect(options(`  query: q,`)).toMatchObject({ input: "query", body: false });
    expect(options(`  body: b,`)).toMatchObject({ input: "none", body: true });
    expect(options(`  form: f,`)).toMatchObject({ input: "form", body: false });
    expect(options(`  query: q, form: f,`)).toMatchObject({ input: "form", ts: { schemas: { query: {}, form: {} } } });
    expect(options(`  body: undefined,`)).toMatchObject({ body: false, ts: { schemas: {} } });
  });
});

describe("findRouteFiles", () => {
  let root = "";
  function app(...files: string[]) {
    root = mkdtempSync(join(tmpdir(), "next-bridge-"));
    for (const name of files) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), "");
    }
    return root;
  }
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("finds route files in sorted order", async () => {
    app(
      "app/api/route.ts",
      "app/api/z/route.go",
      "app/api/post/[id]/route.tsx",
      "app/api/post/route.ts",
      "app/api/post/schema.ts",
      "app/api/post/route.test.ts",
      "app/api/post/route.js",
      "app/api/a/route.go",
      "app/api/a/helper.go",
      "app/other/route.ts",
      "lib/api/route.ts",
    );
    expect(await findRouteFiles(root)).toMatchObject({
      ts: ["app/api/post/[id]/route.tsx", "app/api/post/route.ts", "app/api/route.ts"],
      go: ["app/api/a/route.go", "app/api/z/route.go"],
    });
  });

  it("follows the folder rules of Next", async () => {
    app(
      "app/api/(group)/a/route.ts",
      "app/api/@slot/b/route.ts",
      "app/api/%5Fc/route.ts",
      "app/api/_private/deep/route.ts",
      "app/api/x/(.)d/route.ts",
      "app/api/x/(..)d/route.ts",
      "app/api/x/(..)(..)d/route.ts",
      "app/api/x/(...)d/route.ts",
    );
    expect((await findRouteFiles(root)).ts).toEqual([
      "app/api/%5Fc/route.ts",
      "app/api/(group)/a/route.ts",
      "app/api/@slot/b/route.ts",
    ]);
  });

  it("uses src/app only without app", async () => {
    app("src/app/api/a/route.ts", "src/app/api/b/route.go");
    expect(await findRouteFiles(root)).toMatchObject({ ts: ["src/app/api/a/route.ts"], go: ["src/app/api/b/route.go"] });
    mkdirSync(join(root, "app"));
    expect(await findRouteFiles(root)).toMatchObject({ ts: [], go: [] });
  });

  it("follows symlinks and ignores broken ones", async () => {
    app("app/api/a/route.ts", "shared/b/route.ts");
    symlinkSync(join(root, "shared"), join(root, "app/api/linked"));
    symlinkSync(join(root, "missing"), join(root, "app/api/broken"));
    expect((await findRouteFiles(root)).ts).toEqual(["app/api/a/route.ts", "app/api/linked/b/route.ts"]);
  });

  it("returns nothing without an api folder", async () => {
    expect(await findRouteFiles(app("app/page.tsx"))).toMatchObject({ ts: [], go: [] });
    expect(await findRouteFiles(app("package.json"))).toMatchObject({ ts: [], go: [] });
  });
});
