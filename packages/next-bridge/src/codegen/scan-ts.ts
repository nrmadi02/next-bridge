import { existsSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { type ParserPlugin, parse } from "@babel/parser";
import * as t from "@babel/types";
import type { Diagnostic, Method, OperationKind, RouteIR, ScanResult, SchemaImport } from "./ir";
import { mapRoutePath } from "./validate";

/**
 * Finds the route files that Next serves below `app/api` or `src/app/api`. Paths are sorted, POSIX,
 * and relative to `root`, the folder with next.config.
 */
export async function findRouteFiles(root: string): Promise<{ ts: string[]; go: string[]; folders: string[] }> {
  const found: { ts: string[]; go: string[]; folders: string[] } = { ts: [], go: [], folders: [] };

  async function visit(folder: string): Promise<void> {
    found.folders.push(folder);
    const entries = await readdir(join(root, folder), { withFileTypes: true });
    await Promise.all(
      entries.map(async (entry) => {
        const path = `${folder}/${entry.name}`;
        // Next follows symlinks. A broken one has no stats.
        const stats = entry.isSymbolicLink() ? await stat(join(root, path)).catch(() => undefined) : entry;
        if (stats?.isDirectory()) {
          // Private folders are not routed. Intercepting routes, "(.)x", only match client-side
          // navigation, so a request to their URL would not reach them.
          if (!/^(_|\(\.{1,3}\))/.test(entry.name)) await visit(path);
        } else if (stats?.isFile()) {
          if (entry.name === "route.ts" || entry.name === "route.tsx") found.ts.push(path);
          if (entry.name === "route.go") found.go.push(path);
        }
      }),
    );
  }

  // Next ignores src/app if app exists.
  const api = existsSync(join(root, "app")) ? "app/api" : "src/app/api";
  if (existsSync(join(root, api))) await visit(api);
  found.ts.sort();
  found.go.sort();
  return found;
}

/** Scans TS route files. `files` are relative to `root`, as returned by `findRouteFiles`. */
export async function scanTs(root: string, files: string[]): Promise<ScanResult> {
  const results = await Promise.all(
    files.map(async (file) => scanTsSource(file, await readFile(join(root, file), "utf8"))),
  );
  return {
    version: 1,
    routes: results.flatMap((result) => result.routes),
    types: {},
    diagnostics: results.flatMap((result) => result.diagnostics),
    watch: [],
  };
}

const sdkModule = "next-go-bridge/server";
/** The functions that make an operation, with its kind. */
const builders = {
  defineHandler: "json",
  defineStream: "stream",
  defineFile: "file",
} as const satisfies Record<string, OperationKind>;
type Builder = keyof typeof builders;
const methods: readonly string[] = ["GET", "POST", "PUT", "PATCH", "DELETE"] satisfies Method[];
/** Methods that Next routes but next-bridge does not support. */
const otherMethods = ["HEAD", "OPTIONS"];

/** A name declared at the top level of the file. */
type Binding =
  /** `name` is null for `import * as x`. */
  | { kind: "import"; specifier: string; name: string | null }
  | { kind: "variable"; init: t.Expression; constant: boolean }
  /** Functions, classes, and destructured variables. Only searched for uses of the SDK. */
  | { kind: "other"; node: t.Node };

type Bindings = Map<string, Binding>;

/** Reads the syntax of one route file. Nothing is executed or resolved. */
export function scanTsSource(file: string, code: string): Pick<ScanResult, "routes" | "diagnostics"> {
  const routes: RouteIR[] = [];
  const diagnostics: Diagnostic[] = [];
  // Handlers without the SDK are none of our business, not even if they do not parse.
  if (!code.includes(sdkModule)) return { routes, diagnostics };

  const report = (code: Diagnostic["code"], line: number, message: string, hint: string) => {
    diagnostics.push({ severity: "error", code, message, hint, file, line });
  };

  let body: t.Statement[];
  try {
    body = parseModule(file, code).body;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    const { loc } = error as SyntaxError & { loc?: { line: number } };
    report("invalid-source", loc?.line ?? 1, error.message.replace(/\s*\(\d+:\d+\)$/, ""), "Fix the syntax error.");
    return { routes, diagnostics };
  }

  const bindings = readBindings(body);
  const path = mapRoutePath(file);

  for (const { method, value, line } of readExports(body)) {
    const supported = methods.includes(method);
    if (!supported && !otherMethods.includes(method)) continue;

    const found = supported ? findBuilderCall(value, bindings) : undefined;
    if (!found) {
      const builder = usedBuilder(value, bindings);
      if (!builder) continue;
      if (supported) {
        report(
          "invalid-handler",
          line,
          `${method} uses ${builder} in a form that is not supported.`,
          `Write "export const ${method} = ${builder}({ ... })" without a wrapper.`,
        );
      } else {
        report(
          "invalid-handler",
          line,
          `${builder} does not support ${method}.`,
          `Use one of ${methods.join(", ")}, or write ${method} without ${builder}.`,
        );
      }
      continue;
    }

    const { call, builder } = found;
    const options = call.arguments.length === 1 ? unwrap(call.arguments[0]!) : undefined;
    if (!t.isObjectExpression(options)) {
      report(
        "invalid-handler",
        lineOf(call),
        `The options of ${method} cannot be read.`,
        `Pass one object literal: "${builder}({ ... })".`,
      );
      continue;
    }

    const properties = new Map<string, t.ObjectProperty | t.ObjectMethod>();
    let unreadable: t.Node | undefined;
    for (const property of options.properties) {
      const key = t.isSpreadElement(property) ? undefined : keyOf(property.key, property.computed);
      if (key === undefined || t.isSpreadElement(property)) unreadable ??= property;
      else properties.set(key, property);
    }
    if (unreadable) {
      report(
        "invalid-handler",
        lineOf(unreadable),
        `The options of ${method} contain a spread or a computed key, which can hide other options.`,
        "Write every option directly in the object literal.",
      );
      continue;
    }

    const handler = properties.get("handler");
    const name = handler && readHandlerName(handler, bindings);
    if (!name) {
      if (name === null) {
        report(
          "anonymous-handler",
          lineOf(handler!),
          `The handler of ${method} has no name, so its operation cannot be named.`,
          `Write "handler: ${example(builder, "getPost")}" or pass a named function. The name becomes the operation name.`,
        );
      } else {
        report(
          "invalid-handler",
          lineOf(handler ?? call),
          handler
            ? `The handler of ${method} is not a function or the name of one.`
            : `${method} has no "handler" option.`,
          `Set "handler" to a named function, or to the name of a function that is declared in or imported into this file.`,
        );
      }
      continue;
    }

    const fn = findFunction(handler!, bindings);
    if (builder === "defineStream" && fn && !(fn.async && fn.generator)) {
      report(
        "invalid-handler",
        lineOf(handler!),
        `The handler of ${method} is not an async generator, so it cannot be used in defineStream.`,
        `Write "${example(builder, name)}" and yield the chunks, or use defineHandler to send one result.`,
      );
      continue;
    }
    if (builder !== "defineStream" && fn?.generator) {
      report(
        "invalid-handler",
        lineOf(handler!),
        `The handler of ${method} is a generator, so it cannot be used in ${builder}.`,
        builder === "defineFile"
          ? 'Return one result, such as "{ body }". The body can be a ReadableStream.'
          : "Use defineStream with an async generator to send a stream, or return one result.",
      );
      continue;
    }

    const before = properties.get("before");
    const guard = before && readGuard(before, bindings);
    if (before && guard === undefined) {
      report(
        "invalid-handler",
        lineOf(before),
        `The option "before" of ${method} is not a function or the name of one.`,
        `Set "before" to a guard that is declared in or imported into this file, or remove it.`,
      );
      continue;
    }

    const schemas: NonNullable<RouteIR["ts"]>["schemas"] = {};
    for (const option of ["params", "query", "body", "form"] as const) {
      const property = properties.get(option);
      const schema = property && readSchema(property, bindings);
      if (schema) schemas[option] = schema;
    }
    const arrays = properties.get("arrays");
    const names = arrays && readArrays(arrays, bindings);
    routes.push({
      runtime: "ts",
      kind: builders[builder],
      method: method as Method,
      ...path,
      name,
      input: schemas.form ? "form" : schemas.query ? "query" : "none",
      body: schemas.body !== undefined,
      ...(guard !== undefined && { guard }),
      source: { file, line },
      ts: { schemas, ...(names && { arrays: names }) },
    });
  }
  return { routes, diagnostics };
}

/** Throws a SyntaxError if the code has one. */
export function parseModule(file: string, code: string): t.Program {
  const plugins: ParserPlugin[] = ["decorators-legacy", "explicitResourceManagement"];
  if (/\.[cm]?tsx?$/.test(file)) plugins.push("typescript");
  // In .ts files, JSX would conflict with the assertion "<T>x".
  if (!/\.[cm]?ts$/.test(file)) plugins.push("jsx");
  return parse(code, { sourceType: "module", plugins }).program;
}

/** Collects the top-level values. Types and type-only imports are left out. */
function readBindings(body: t.Statement[]): Bindings {
  const bindings: Bindings = new Map();
  for (const statement of body) {
    if (t.isImportDeclaration(statement)) {
      if (statement.importKind === "type") continue;
      const specifier = statement.source.value;
      for (const item of statement.specifiers) {
        if (t.isImportSpecifier(item)) {
          if (item.importKind !== "type") {
            bindings.set(item.local.name, { kind: "import", specifier, name: nameOf(item.imported) });
          }
        } else {
          const name = t.isImportDefaultSpecifier(item) ? "default" : null;
          bindings.set(item.local.name, { kind: "import", specifier, name });
        }
      }
      continue;
    }

    const declaration =
      t.isExportNamedDeclaration(statement) || t.isExportDefaultDeclaration(statement)
        ? statement.declaration
        : statement;
    if (t.isVariableDeclaration(declaration)) {
      const constant = declaration.kind === "const";
      for (const { id, init } of declaration.declarations) {
        if (t.isIdentifier(id)) {
          bindings.set(id.name, init ? { kind: "variable", init, constant } : { kind: "other", node: id });
        } else if (init) {
          for (const name of Object.keys(t.getBindingIdentifiers(id))) {
            bindings.set(name, { kind: "other", node: init });
          }
        }
      }
    } else if ((t.isFunctionDeclaration(declaration) || t.isClassDeclaration(declaration)) && declaration.id) {
      bindings.set(declaration.id.name, { kind: "other", node: declaration });
    }
  }
  return bindings;
}

type ExportedValue = { method: string; value: t.Node; line: number };

/** The exported values of the file, in source order. Re-exports from other files are not followed. */
function readExports(body: t.Statement[]): ExportedValue[] {
  const values: ExportedValue[] = [];
  for (const statement of body) {
    if (!t.isExportNamedDeclaration(statement) || statement.exportKind === "type" || statement.source) continue;
    const { declaration } = statement;
    if (t.isVariableDeclaration(declaration)) {
      for (const { id, init } of declaration.declarations) {
        if (!init) continue;
        // A destructured value cannot be a builder call, so it is only searched for uses of the SDK.
        const value = t.isIdentifier(id) ? init : t.arrayExpression([init]);
        for (const { name, loc } of Object.values(t.getBindingIdentifiers(id))) {
          values.push({ method: name, value, line: loc!.start.line });
        }
      }
    } else if ((t.isFunctionDeclaration(declaration) || t.isClassDeclaration(declaration)) && declaration.id) {
      values.push({ method: declaration.id.name, value: declaration, line: lineOf(declaration) });
    }
    for (const specifier of statement.specifiers) {
      if (!t.isExportSpecifier(specifier) || specifier.exportKind === "type") continue;
      values.push({ method: nameOf(specifier.exported), value: specifier.local, line: lineOf(specifier) });
    }
  }
  return values;
}

/** How a handler looks in the hints. */
const example = (builder: Builder, name: string) =>
  `async function${builder === "defineStream" ? "*" : ""} ${name}(...) { ... }`;

/** Follows constants of this file. The result is an identifier if the value is not in this file. */
function resolve(value: t.Node, bindings: Bindings): t.Node {
  const seen = new Set<string>();
  let node = unwrap(value);
  while (t.isIdentifier(node) && !seen.has(node.name)) {
    seen.add(node.name);
    const binding = bindings.get(node.name);
    if (binding?.kind !== "variable") break;
    node = unwrap(binding.init);
  }
  return node;
}

/** Follows constants of this file to a direct call of a builder. */
function findBuilderCall(value: t.Node, bindings: Bindings): { call: t.CallExpression; builder: Builder } | undefined {
  const call = resolve(value, bindings);
  const builder = t.isCallExpression(call) ? builderOf(unwrap(call.callee), bindings) : undefined;
  return t.isCallExpression(call) && builder ? { call, builder } : undefined;
}

/** The builder that `node` refers to: the imported name, or `x.defineHandler` with `import * as x`. */
function builderOf(node: t.Node, bindings: Bindings): Builder | undefined {
  const reference = readImport(node, bindings);
  if (reference?.specifier !== sdkModule || reference.path.length !== 1) return undefined;
  const name = reference.path[0]!;
  return Object.hasOwn(builders, name) ? (name as Builder) : undefined;
}

/** Reads `a.b["c"]` where `a` is an import. `path` starts with the name of the export. */
function readImport(node: t.Node, bindings: Bindings): { specifier: string; path: string[] } | undefined {
  const members: string[] = [];
  let object = unwrap(node);
  while (t.isMemberExpression(object)) {
    const key = keyOf(object.property, object.computed);
    if (key === undefined) return undefined;
    members.unshift(key);
    object = unwrap(object.object);
  }
  const binding = t.isIdentifier(object) ? bindings.get(object.name) : undefined;
  if (binding?.kind !== "import") return undefined;
  return { specifier: binding.specifier, path: binding.name === null ? members : [binding.name, ...members] };
}

/** The first builder that `root` refers to, directly or through other top-level names. */
function usedBuilder(root: t.Node, bindings: Bindings): Builder | undefined {
  const seen = new Set<string>();
  let found: Builder | undefined;

  function search(root: t.Node): boolean {
    // Names declared anywhere inside are ignored, which is simpler than tracking scopes. At worst,
    // a handler that also shadows the name of its builder is skipped.
    const local = new Set<string>();
    walk(root, undefined, (node) => {
      if (t.isFunction(node) || t.isVariableDeclarator(node) || t.isClass(node) || t.isCatchClause(node)) {
        addDeclaredNames(node, local);
      }
      return false;
    });

    return walk(root, undefined, (node, parent) => {
      if (t.isMemberExpression(node)) return (found = builderOf(node, bindings)) !== undefined;
      if (!t.isIdentifier(node) || local.has(node.name) || (parent && !t.isReferenced(node, parent))) return false;
      if ((found = builderOf(node, bindings))) return true;
      if (seen.has(node.name)) return false;
      seen.add(node.name);
      const binding = bindings.get(node.name);
      if (binding?.kind === "variable") return search(binding.init);
      return binding?.kind === "other" && search(binding.node);
    });
  }
  search(root);
  return found;
}

function addDeclaredNames(node: t.Function | t.VariableDeclarator | t.Class | t.CatchClause, names: Set<string>): void {
  const patterns: (t.Node | null | undefined)[] = [];
  if (t.isFunction(node)) {
    for (const parameter of node.params) {
      patterns.push(t.isTSParameterProperty(parameter) ? parameter.parameter : parameter);
    }
  }
  if (t.isCatchClause(node)) patterns.push(node.param);
  if ("id" in node) patterns.push(node.id);
  for (const pattern of patterns) {
    if (pattern) for (const name of Object.keys(t.getBindingIdentifiers(pattern))) names.add(name);
  }
}

/** Visits the values below `node`, not its types, until `visit` returns true. */
export function walk(node: t.Node, parent: t.Node | undefined, visit: (node: t.Node, parent?: t.Node) => boolean): boolean {
  if (isAssertion(node)) return walk(node.expression, node, visit);
  if (t.isTypeScript(node) && !t.isTSParameterProperty(node)) return false;
  if (visit(node, parent)) return true;
  for (const key of t.VISITOR_KEYS[node.type] ?? []) {
    const child = (node as unknown as Record<string, t.Node | (t.Node | null)[] | null | undefined>)[key];
    for (const item of Array.isArray(child) ? child : [child]) {
      if (item && walk(item, node, visit)) return true;
    }
  }
  return false;
}

/** The operation name, null for an anonymous function, or undefined if the handler is not supported. */
function readHandlerName(property: t.ObjectProperty | t.ObjectMethod, bindings: Bindings): string | null | undefined {
  if (t.isObjectMethod(property)) return property.kind === "method" ? null : undefined;
  const value = unwrap(property.value);
  if (t.isArrowFunctionExpression(value)) return null;
  if (t.isFunctionExpression(value)) return value.id?.name ?? null;
  // The local name counts, also for `import { a as b }`: it is the name written in the route file,
  // it is the only name of a default import, and it lets the user resolve a collision here.
  if (t.isIdentifier(value) && bindings.has(value.name)) return value.name;
  return undefined;
}

/** `guard` as described in ir.ts, or undefined if the value cannot be a guard. */
function readGuard(property: t.ObjectProperty | t.ObjectMethod, bindings: Bindings): string | undefined {
  const inline = "(inline)";
  if (t.isObjectMethod(property)) return inline;
  const members: string[] = [];
  let value = unwrap(property.value);
  while (t.isMemberExpression(value)) {
    const key = keyOf(value.property, value.computed);
    if (key === undefined) return inline;
    members.unshift(key);
    value = unwrap(value.object);
  }
  if (t.isLiteral(resolve(value, bindings))) return undefined;
  if (!t.isIdentifier(value)) return inline;
  const binding = bindings.get(value.name);
  if (!binding) return undefined;
  // Unlike for a handler, the name in the other file counts: `import { allowAll as requireUser }`
  // must not look like a check. Only a default import has no other name.
  const name = binding.kind === "import" && binding.name !== null && binding.name !== "default" ? binding.name : value.name;
  return [name, ...members].join(".");
}

/** The function behind a handler, or undefined if it is not in this file. */
function findFunction(property: t.ObjectProperty | t.ObjectMethod, bindings: Bindings) {
  if (t.isObjectMethod(property)) return property;
  const value = resolve(property.value, bindings);
  if (t.isIdentifier(value)) {
    const binding = bindings.get(value.name);
    return binding?.kind === "other" && t.isFunctionDeclaration(binding.node) ? binding.node : undefined;
  }
  return t.isFunctionExpression(value) || t.isArrowFunctionExpression(value) ? value : undefined;
}

function readSchema(property: t.ObjectProperty | t.ObjectMethod, bindings: Bindings): SchemaImport | undefined {
  if (t.isObjectMethod(property)) return { from: "inline", line: lineOf(property) };
  const { value } = property;
  const line = lineOf(value);
  if (t.isIdentifier(value, { name: "undefined" })) return undefined;
  const reference = readImport(value, bindings);
  const [name, ...members] = reference?.path ?? [];
  if (!reference || name === undefined) return { from: "inline", line };
  return { from: "import", specifier: reference.specifier, export: name, members, line };
}

/** The option `arrays`, as described in ir.ts. */
function readArrays(property: t.ObjectProperty | t.ObjectMethod, bindings: Bindings): string[] | "unknown" | undefined {
  if (t.isObjectMethod(property)) return "unknown";
  let value = unwrap(property.value);
  if (t.isIdentifier(value, { name: "undefined" })) return undefined;
  const seen = new Set<string>();
  while (t.isIdentifier(value) && !seen.has(value.name)) {
    seen.add(value.name);
    const binding = bindings.get(value.name);
    if (binding?.kind !== "variable" || !binding.constant) return "unknown";
    value = unwrap(binding.init);
  }
  if (!t.isArrayExpression(value)) return "unknown";
  const names = value.elements.map((item) => item && unwrap(item));
  return names.every((name) => t.isStringLiteral(name)) ? names.map((name) => name.value) : "unknown";
}

const isAssertion = (node: t.Node) =>
  t.isTSAsExpression(node) ||
  t.isTSSatisfiesExpression(node) ||
  t.isTSNonNullExpression(node) ||
  t.isTSTypeAssertion(node) ||
  t.isTSInstantiationExpression(node);

/** Removes syntax without effect at runtime. The parser already drops parentheses. */
function unwrap(node: t.Node): t.Node {
  while (isAssertion(node)) node = node.expression;
  return node;
}

/** The name of a property key, or undefined if it is only known at runtime. */
function keyOf(key: t.Node, computed: boolean): string | undefined {
  if (t.isStringLiteral(key)) return key.value;
  return !computed && t.isIdentifier(key) ? key.name : undefined;
}

const nameOf = (node: t.Identifier | t.StringLiteral) => (t.isIdentifier(node) ? node.name : node.value);

const lineOf = (node: t.Node) => node.loc!.start.line;
