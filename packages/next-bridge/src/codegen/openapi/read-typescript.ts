import { join, relative, resolve } from "node:path";
import type { Diagnostic, RouteIR } from "../ir";
import { compare } from "../text";
import { type Compiler, openCompiler, type TypeProblem } from "./compiler";
import { Converter } from "./convert";
import type { ApiSchemas, OperationSchemas } from "./types";

export type ReadTypeScriptOptions = {
  /** The folder with next.config. */
  root: string;
  /** Those in Go are ignored. */
  routes: RouteIR[];
  /** `typescript.tsconfigPath` of next.config, relative to `root`. */
  tsconfigPath?: string;
};

/** With an error in `diagnostics`, there are no schemas: a type that is wrong can look like `any`. */
export type ReadTypeScriptResult =
  | { schemas: ApiSchemas; diagnostics: [] }
  | { schemas?: undefined; diagnostics: Diagnostic[] };

/**
 * Reads the types of all operations in TypeScript with the compiler of the app. The files that
 * `generate` writes must be up to date, because routes can use them. It only throws if it cannot run, for
 * example because the version of TypeScript is not supported.
 */
export async function readTypeScript({ root, routes, tsconfigPath }: ReadTypeScriptOptions): Promise<ReadTypeScriptResult> {
  root = resolve(root);
  const operations = routes
    .filter(({ runtime }) => runtime === "ts")
    .map((route) => ({ id: [...route.namespace, route.name].join("."), route }))
    .sort((a, b) => compare(a.id, b.id));
  const schemas: ApiSchemas = { operations: new Map(), named: new Map(), warnings: [] };
  // An app with only Go routes does not need TypeScript.
  if (operations.length === 0) return { schemas, diagnostics: [] };

  const files = [...new Set(operations.map(({ route }) => join(root, route.source.file)))];
  const compiler = await openCompiler(root, files, tsconfigPath);
  try {
    const problems = compiler.problems();
    if (problems.length > 0) return { diagnostics: toDiagnostics(problems, root, tsconfigPath) };

    const converter = new Converter(compiler, root);
    const diagnostics: Diagnostic[] = [];
    for (const { id, route } of operations) {
      converter.routeFile = route.source.file;
      const operation = readOperation(compiler, converter, id, route, join(root, route.source.file));
      if (operation) schemas.operations.set(id, operation);
      else diagnostics.push(hiddenTypes(route));
    }
    if (diagnostics.length > 0) return { diagnostics };

    schemas.named = new Map([...converter.named].sort(([a], [b]) => compare(a, b)));
    schemas.warnings = [...converter.warnings].sort(compare);
    if (!compiler.strictNullChecks) {
      schemas.warnings.unshift('"strict" is off in tsconfig.json, so the document does not tell which values can be null or missing');
    }
    return { schemas, diagnostics: [] };
  } finally {
    compiler.close();
  }
}

function readOperation(
  compiler: Compiler,
  converter: Converter,
  id: string,
  { kind, method }: RouteIR,
  file: string,
): OperationSchemas | undefined {
  const handler = compiler.handler(file, method);
  if (!handler) return undefined;
  const typeOf = (type: typeof handler.type, name: string) =>
    compiler.properties(type).find((property) => property.name === name)?.type;

  /** Both markers are optional, so their types also contain `undefined`. */
  const markerOf = (name: string) => {
    const marker = typeOf(handler.type, name);
    if (!marker || compiler.kind(marker) !== "union") return marker;
    return compiler.members(marker).find((member) => compiler.kind(member) !== "undefined");
  };
  const types = markerOf("__types");
  const marker = markerOf("__result");
  const result = marker && typeOf(marker, "raw");
  if (!result || !types || !typeOf(types, "output")) return undefined;

  const part = (name: string) => typeOf(types, name)!;
  const body = part("body");
  converter.isInput = true;
  const bodySchema = converter.schema(body, [id, "body"]);
  const inputs = {
    params: converter.fields(part("params"), [id, "params"]),
    query: converter.fields(part("query"), [id, "query"]),
    form: converter.fields(part("form"), [id, "form"], true),
  };
  converter.isInput = false;
  const output = kind === "file" ? undefined : converter.schema(result, [id, "output"]);
  return {
    ...(handler.description && { description: handler.description }),
    ...inputs,
    ...(bodySchema && { body: { schema: bodySchema, required: !converter.mayBeOmitted(body) && !isOpen(compiler, body) } }),
    ...(output && { output }),
    ...(output && kind === "json" && converter.mayBeOmitted(result) && { outputOptional: true as const }),
    errors: compiler
      .properties(part("errors"))
      .map(({ name, type }) => ({ code: name, data: converter.schema(type, [id, "errors", name]) }))
      .sort((a, b) => compare(a.code, b.code)),
  };
}

/** A schema such as `z.unknown()` also accepts a request without a body. */
const isOpen = (compiler: Compiler, type: Parameters<Compiler["kind"]>[0]) => ["any", "unknown"].includes(compiler.kind(type));

function toDiagnostics(problems: TypeProblem[], root: string, tsconfigPath = "tsconfig.json"): Diagnostic[] {
  const diagnostics = problems.map(({ file, line = 1, message }): Diagnostic => ({
    severity: "error",
    code: "invalid-source",
    message,
    hint: "Fix the error. Without correct types, the document would be incomplete.",
    file: file ? relative(root, file).replaceAll("\\", "/") : tsconfigPath,
    line,
  }));
  return diagnostics.sort((a, b) => compare(a.file, b.file) || a.line - b.line || compare(a.message, b.message));
}

const hiddenTypes = ({ method, source }: RouteIR): Diagnostic => ({
  severity: "error",
  code: "invalid-handler",
  message: `The type of ${method} does not tell what the handler receives and returns.`,
  hint: `Write "export const ${method} = defineHandler({ ... })" without a type annotation, and use one version of next-go-bridge.`,
  ...source,
});
