import { statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, resolve } from "node:path";
import { parseExpression } from "@babel/parser";
import * as t from "@babel/types";

/** The options of a tsconfig.json that decide what an import refers to. All paths are absolute. */
export type ImportOptions = {
  baseUrl?: string;
  /** `folder` is what the paths are relative to. */
  paths?: { folder: string; patterns: Record<string, string[]> };
  verbatimModuleSyntax?: boolean;
};

/**
 * Reads the tsconfig.json of the app in `root` and the files that it extends. Problems in them are ignored, because
 * Next and the editor report them. The files are added to `files`.
 */
export async function readImportOptions(
  root: string,
  files: Set<string>,
  path = "tsconfig.json",
): Promise<ImportOptions> {
  async function read(file: string, parents: string[]): Promise<ImportOptions> {
    files.add(file);
    const text = await readFile(file, "utf8").catch(() => undefined);
    const config = text === undefined ? undefined : parseJson(text);
    if (!isObject(config) || parents.includes(file)) return {};

    const options: ImportOptions = {};
    for (const name of [config.extends].flat()) {
      const parent = typeof name === "string" ? findConfig(name, file) : undefined;
      if (parent) Object.assign(options, await read(parent, [...parents, file]));
    }
    const { baseUrl, paths, verbatimModuleSyntax } = isObject(config.compilerOptions) ? config.compilerOptions : {};
    const folder = dirname(file);
    const absolute = (path: string) => resolve(folder, path.replace("${configDir}", root));
    if (typeof baseUrl === "string") options.baseUrl = absolute(baseUrl);
    if (typeof verbatimModuleSyntax === "boolean") options.verbatimModuleSyntax = verbatimModuleSyntax;
    if (isObject(paths)) {
      const patterns = Object.entries(paths).map(([pattern, targets]): [string, string[]] => {
        const list = Array.isArray(targets) ? targets.filter((target) => typeof target === "string") : [];
        return [pattern, list.map((target) => target.replace("${configDir}", root))];
      });
      options.paths = { folder, patterns: Object.fromEntries(patterns) };
    }
    return options;
  }

  const options = await read(resolve(root, path), []);
  if (options.paths && options.baseUrl) options.paths.folder = options.baseUrl;
  return options;
}

function findConfig(name: string, from: string): string | undefined {
  if (/^\.\.?(\/|$)/.test(name) || isAbsolute(name)) {
    const path = resolve(dirname(from), name);
    return statSync(path, { throwIfNoEntry: false })?.isFile() ? path : `${path}.json`;
  }
  const require = createRequire(from);
  for (const path of [name, `${name}.json`, `${name}/tsconfig.json`]) {
    try {
      const file = require.resolve(path);
      if (file.endsWith(".json")) return file;
    } catch {
      // Try the next one.
    }
  }
  return undefined;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Parses JSON with comments and trailing commas. Returns undefined if that fails. */
function parseJson(text: string): unknown {
  try {
    return valueOf(parseExpression(text.replace(/^\uFEFF/, "")));
  } catch {
    return undefined;
  }
}

function valueOf(node: t.Node | null): unknown {
  if (t.isStringLiteral(node) || t.isNumericLiteral(node) || t.isBooleanLiteral(node)) return node.value;
  if (t.isArrayExpression(node)) return node.elements.map(valueOf);
  if (t.isObjectExpression(node)) {
    return Object.fromEntries(
      node.properties.flatMap((property) =>
        t.isObjectProperty(property) && t.isStringLiteral(property.key)
          ? [[property.key.value, valueOf(property.value)]]
          : [],
      ),
    );
  }
  return null;
}
