import { realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import * as t from "@babel/types";
import type { Diagnostic, RouteIR, SchemaImport } from "./ir";
import { parseModule, walk } from "./scan-ts";
import { type ImportOptions, readImportOptions } from "./tsconfig";

const optionNames = ["params", "query", "body", "form"] as const;

/**
 * Finds out which schemas of the TS routes the browser can use. A schema in a route file cannot be
 * used, and neither can one whose file imports code for the server, directly or indirectly. The
 * imported ones among them are in `skipped`. The files that this depends on are added to `files`.
 */
export async function checkSchemas(
  root: string,
  routes: RouteIR[],
  files: Set<string>,
  tsconfigPath?: string,
): Promise<{ skipped: Set<SchemaImport>; diagnostics: Diagnostic[] }> {
  const skipped = new Set<SchemaImport>();
  const isImported = ({ ts }: RouteIR) => Object.values(ts?.schemas ?? {}).some(({ from }) => from === "import");
  const modules = routes.some(isImported) ? new Modules(root, files, await readImportOptions(root, files, tsconfigPath)) : undefined;

  const diagnostics = routes.map(async ({ name, source: { file }, ts }): Promise<Diagnostic[]> => {
    const inline: string[] = [];
    /** The options for each problem. */
    const problems = new Map<string, string[]>();
    for (const option of optionNames) {
      const schema = ts?.schemas[option];
      if (schema?.from === "inline") inline.push(option);
      if (schema?.from !== "import") continue;
      const problem = await modules!.findProblem(join(root, file), schema.specifier);
      if (!problem) continue;
      skipped.add(schema);
      problems.set(problem, [...(problems.get(problem) ?? []), option]);
    }

    const report = (code: Diagnostic["code"], options: string[], reason: string, hint: string): Diagnostic => {
      const list = options.map((option) => `"${option}"`).join(", ").replace(/, (?=[^,]*$)/, " and ");
      const message = `The browser does not check ${list} of ${name}, because ${reason}.`;
      const line = ts!.schemas[options[0] as (typeof optionNames)[number]]!.line;
      return { severity: "info", code, message, hint, file, line };
    };
    const found = [...problems].map(([problem, options]) =>
      report(
        "server-only-schema",
        options,
        problem,
        problem.endsWith(notFound)
          ? "Check the path. Aliases are read from tsconfig.json."
          : 'Move the schema to a file that only imports code for the browser. Imports that are only needed for types can be "import type".',
      ),
    );
    if (inline.length > 0) {
      const names = inline.map((option) => name + option[0]!.toUpperCase() + option.slice(1));
      const hint = [
        `Move ${inline.length > 1 ? "the schemas" : "the schema"} to a file without server code, such as schema.ts next to the route:`,
        ...names.map((name) => `  export const ${name} = ...;`),
        `Then import ${inline.length > 1 ? "them" : "it"} in the route:`,
        `  import { ${names.join(", ")} } from "./schema";`,
      ].join("\n");
      const reason = inline.length > 1 ? "the schemas are written in the route file" : "the schema is written in the route file";
      found.push(report("inline-schema", inline, reason, hint));
    }
    return found;
  });
  return { diagnostics: (await Promise.all(diagnostics)).flat(), skipped };
}

const notFound = ", which was not found";

/** Modules that do not work in a browser. Node's own modules are added by `isBuiltin`. */
const serverModules = [
  "server-only",
  "next/headers",
  "next/server",
  "next/cache",
  "next/og",
  "react-dom/server",
  "next-go-bridge/server",
  "next-go-bridge/client/server",
  "next-go-bridge/config",
];

/** In the order of Next. */
const extensions = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".mts", ".cjs", ".cts", ".json"];

type Import = { specifier: string; /** `import { type A } from "a"` */ typesOnly: boolean };
type Module = { imports: Import[]; /** Why the browser cannot use the file, whatever it imports. */ problem?: string };

/** The local files that schemas are imported from. Every file is read once. */
class Modules {
  private readonly modules = new Map<string, Promise<Module>>();
  /** The result of `resolve`, by file and specifier. */
  private readonly targets = new Map<string, string | undefined | { problem: string }>();
  /** The result of `search`, by its first file. */
  private readonly results = new Map<string, Promise<string | undefined>>();

  constructor(
    private readonly root: string,
    private readonly files: Set<string>,
    private readonly options: ImportOptions,
  ) {}

  /** Why the browser cannot load the import `specifier` of `file`. Undefined if it can. */
  async findProblem(file: string, specifier: string): Promise<string | undefined> {
    const target = this.resolve(specifier, file);
    if (typeof target === "object") return target.problem;
    if (target === undefined) return undefined;
    let result = this.results.get(target);
    if (!result) this.results.set(target, (result = this.search(target)));
    return result;
  }

  private async search(entry: string): Promise<string | undefined> {
    const found = new Set([entry]);
    for (const file of found) {
      const { imports, problem } = await this.read(file);
      if (problem) return `${this.nameOf(file)} ${problem}`;
      for (const { specifier, typesOnly } of imports) {
        // TypeScript removes it, unless this option is set.
        if (typesOnly && !this.options.verbatimModuleSyntax) continue;
        const target = this.resolve(specifier, file);
        if (typeof target === "object") return target.problem;
        if (target !== undefined) found.add(target); // the loop also visits what is added
      }
    }
    return undefined;
  }

  private read(file: string): Promise<Module> {
    let module = this.modules.get(file);
    if (!module) {
      this.files.add(file);
      this.modules.set(file, (module = readModule(file)));
    }
    return module;
  }

  /** Returns a local file, undefined for a package that is not followed, or a problem. */
  private resolve(specifier: string, from: string): string | undefined | { problem: string } {
    const key = `${from}\0${specifier}`;
    if (!this.targets.has(key)) this.targets.set(key, this.findTarget(specifier, from));
    return this.targets.get(key);
  }

  private findTarget(specifier: string, from: string): string | undefined | { problem: string } {
    const problem = (reason = "") => ({ problem: `${this.nameOf(from)} imports "${specifier}"${reason}` });
    if (isBuiltin(specifier) || serverModules.includes(specifier.replace(/\.js$/, ""))) return problem();

    let file = this.findLocal(specifier, dirname(from));
    if (file === undefined) {
      const folder = findPackage(specifier, dirname(from));
      if (folder === undefined) return problem(notFound);
      if (folder.split(sep).includes("node_modules")) return undefined;
      // A package of the workspace, which can have code for the server like any other local file.
      try {
        file = realpathSync(createRequire(from).resolve(specifier));
      } catch {
        // Also if its "exports" only have the condition "import".
        return problem(", a local package whose file could not be found with require.resolve()");
      }
    }
    if (file.split(sep).includes("node_modules")) return undefined;
    if (/^(src\/)?app\/(.*\/)?route\.[jt]sx?$/.test(this.nameOf(file))) return problem(", which is a route file");
    return file;
  }

  private findLocal(specifier: string, folder: string): string | undefined {
    if (/^\.\.?(\/|$)/.test(specifier)) {
      return this.findFile(resolve(folder, specifier), /(^|\/)\.{0,2}$/.test(specifier));
    }
    const { baseUrl, paths } = this.options;
    if (paths) {
      const match = matchPattern(specifier, Object.keys(paths.patterns));
      for (const target of match ? paths.patterns[match.pattern]! : []) {
        const file = this.findFile(resolve(paths.folder, target.replace("*", () => match!.rest)));
        if (file) return file;
      }
    }
    return baseUrl === undefined ? undefined : this.findFile(resolve(baseUrl, specifier));
  }

  private findFile(path: string, isFolder = false): string | undefined {
    const candidates = extensions.map((extension) => join(path, `index${extension}`));
    if (!isFolder) {
      candidates.unshift(...extensions.map((extension) => path + extension));
      // TypeScript code imports "a.ts" as "a.js".
      const [, name, prefix] = /^(.*\.)([cm]?)jsx?$/.exec(path) ?? [];
      if (name) candidates.unshift(`${name}${prefix}ts`, ...(prefix ? [] : [`${name}tsx`]));
      if (/\.([cm]?[jt]sx?|json)$/.test(path) && !/\.d\.[cm]?ts$/.test(path)) candidates.unshift(path);
    }
    let file = candidates.find(isFile);
    // The package.json of a folder can name another file than the index.
    if (file && dirname(file) === path && isFile(join(path, "package.json"))) file = undefined;
    // These would be used instead if they existed.
    for (const candidate of file ? candidates.slice(0, candidates.indexOf(file)) : candidates) this.files.add(candidate);
    return file;
  }

  private nameOf(file: string): string {
    return relative(this.root, file).split(sep).join("/");
  }
}

const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

/** Like TypeScript: an exact match, or else the one with the longest text before "*". */
function matchPattern(specifier: string, patterns: string[]): { pattern: string; rest: string } | undefined {
  if (patterns.includes(specifier)) return { pattern: specifier, rest: "" };
  let best: { pattern: string; rest: string; length: number } | undefined;
  for (const pattern of patterns) {
    const [prefix, suffix] = pattern.split("*");
    if (suffix === undefined || specifier.length < prefix!.length + suffix.length) continue;
    if (!specifier.startsWith(prefix!) || !specifier.endsWith(suffix)) continue;
    if (best && best.length >= prefix!.length) continue;
    const rest = specifier.slice(prefix!.length, specifier.length - suffix.length);
    best = { pattern, rest, length: prefix!.length };
  }
  return best;
}

/** The real folder of a package in node_modules. There is none for an alias that is not in tsconfig.json. */
function findPackage(specifier: string, folder: string): string | undefined {
  const name = /^(@[^/]+\/)?[^/]+/.exec(specifier)?.[0];
  if (!name || /^[.#]/.test(name)) return undefined;
  for (; ; folder = dirname(folder)) {
    const path = join(folder, "node_modules", name);
    if (statSync(path, { throwIfNoEntry: false })) return realpathSync(path);
    if (folder === dirname(folder)) return undefined;
  }
}

/** `process.env.NODE_ENV` or `process.env.NEXT_PUBLIC_...`. Next replaces them, so they are the same in the browser. */
const isPublicVariable = ({ object, property, computed }: t.MemberExpression): boolean =>
  !computed &&
  t.isIdentifier(property) &&
  /^(NODE_ENV$|NEXT_PUBLIC_)/.test(property.name) &&
  t.isMemberExpression(object, { computed: false }) &&
  t.isIdentifier(object.object, { name: "process" }) &&
  t.isIdentifier(object.property, { name: "env" });

/** Whether an identifier is a variable, or a property of the global object. */
const isGlobal = (node: t.Identifier, parent: t.Node): boolean =>
  t.isReferenced(node, parent) ||
  ((t.isMemberExpression(parent) || t.isOptionalMemberExpression(parent)) &&
    t.isIdentifier(parent.object) &&
    /^(globalThis|global)$/.test(parent.object.name));

async function readModule(file: string): Promise<Module> {
  if (file.endsWith(".json")) return { imports: [] };
  let program: t.Program;
  try {
    program = parseModule(basename(file), await readFile(file, "utf8"));
  } catch {
    return { imports: [], problem: "could not be read" };
  }

  const imports: Import[] = [];
  let problem: string | undefined;
  const isType = (item: t.Node) => "importKind" in item ? item.importKind === "type" : "exportKind" in item && item.exportKind === "type";
  for (const statement of program.body) {
    if (t.isImportDeclaration(statement) || t.isExportNamedDeclaration(statement) || t.isExportAllDeclaration(statement)) {
      if (!statement.source || isType(statement)) continue;
      const specifiers = t.isExportAllDeclaration(statement) ? [] : statement.specifiers;
      imports.push({ specifier: statement.source.value, typesOnly: specifiers.length > 0 && specifiers.every(isType) });
    } else if (t.isTSImportEqualsDeclaration(statement) && statement.importKind !== "type") {
      const { moduleReference: reference } = statement;
      if (t.isTSExternalModuleReference(reference)) {
        imports.push({ specifier: reference.expression.value, typesOnly: false });
      }
    }
  }
  /** Uses of `process` and `require` that are known to be fine. */
  const known = new Set<t.Node>();
  const visit = (node: t.Node, parent?: t.Node): boolean => {
    if (t.isDirective(node) && /^use (server|cache)\b/.test(node.value.value)) {
      problem = `has the directive "${node.value.value}"`;
    } else if (
      (t.isCallExpression(node) || t.isOptionalCallExpression(node)) &&
      (t.isImport(node.callee) || t.isIdentifier(node.callee, { name: "require" }))
    ) {
      const [argument] = node.arguments;
      known.add(node.callee);
      if (t.isStringLiteral(argument)) imports.push({ specifier: argument.value, typesOnly: false });
      else problem = "has an import whose path is not a string";
    } else if (t.isMemberExpression(node) && isPublicVariable(node)) {
      known.add((node.object as t.MemberExpression).object);
    } else if (t.isMetaProperty(node) && node.meta.name === "import") {
      problem = 'uses "import.meta"';
    } else if (t.isIdentifier(node) && !known.has(node) && parent && isGlobal(node, parent)) {
      if (node.name === "process") problem = 'uses "process"';
      if (node.name === "require") problem = "has an import whose path is not a string";
    }
    return problem !== undefined;
  };
  walk(program, undefined, visit);
  // walk() leaves out namespaces, together with the types.
  const visitNamespaces = (statements: t.Statement[]): void => {
    for (const statement of statements) {
      let node: t.Node | null | undefined = t.isExportNamedDeclaration(statement) ? statement.declaration : statement;
      while (t.isTSModuleDeclaration(node) && !node.declare) node = node.body;
      if (!t.isTSModuleBlock(node)) continue;
      for (const inner of node.body) walk(inner, node, visit);
      visitNamespaces(node.body);
    }
  };
  visitNamespaces(program.body);
  return { imports, ...(problem !== undefined && { problem }) };
}
