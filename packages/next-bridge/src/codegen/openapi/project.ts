// What the adapters for the versions of TypeScript have in common.
import { readFileSync } from "node:fs";
import type { Kind } from "./compiler";

/** All paths are absolute. `config` is the tsconfig.json. */
export type Project = { root: string; files: string[]; config: string };

export const isInPackage = (file: string) => file.includes("/node_modules/");

/**
 * The files to start from: the routes, and those that declare something for all files. The other files of
 * the app do not matter, and an error in them must not stop anything.
 */
export function rootFiles({ files }: Project, configured: readonly string[]): string[] {
  const global = configured.filter(
    (file) =>
      /\.d\.[cm]?ts$/.test(file) ||
      (/\.[cm]?tsx?$/.test(file) && /\bdeclare\s+(global|module)\b/.test(readFileSync(file, "utf8"))),
  );
  return [...new Set([...files, ...global])];
}

/**
 * Replaces options of the app. Nothing is written, and only some of its files are read, which is an error in a
 * `composite` project.
 */
export const readOnly = { noEmit: true, incremental: false, composite: false };

/** `TypeFlags` has the same names in all versions, but other values. */
export function kindOf(flags: number, names: Record<string, number | string>): Kind {
  const has = (...list: string[]) => list.some((name) => (flags & (names[name] as number)) !== 0);
  // First, because `boolean` and enums are also unions.
  if (has("Union")) return "union";
  if (has("Intersection")) return "intersection";
  if (has("Any")) return "any";
  if (has("Unknown")) return "unknown";
  if (has("Never")) return "never";
  if (has("Null")) return "null";
  if (has("Undefined", "Void")) return "undefined";
  if (has("ESSymbol", "UniqueESSymbol")) return "symbol";
  if (has("BigInt", "BigIntLiteral")) return "bigint";
  if (has("StringLiteral", "NumberLiteral", "BooleanLiteral")) return "literal";
  if (has("String", "TemplateLiteral", "StringMapping")) return "string";
  if (has("Number", "Enum")) return "number";
  if (has("Boolean")) return "boolean";
  if (has("Object")) return "object";
  if (has("NonPrimitive")) return "nonPrimitive";
  return "other";
}

/** The syntax nodes of all versions have these properties. */
export type SyntaxNode = {
  name?: SyntaxNode;
  text?: string;
  initializer?: SyntaxNode;
  expression?: SyntaxNode;
  arguments?: readonly SyntaxNode[];
  properties?: readonly SyntaxNode[];
};

/** The option `handler` in `GET = defineHandler({ handler: ... })`. */
export function findHandlerOption(declaration: SyntaxNode | undefined): SyntaxNode | undefined {
  let call = declaration?.initializer;
  // Behind parentheses, `as`, and `satisfies`.
  while (call && !call.arguments) call = call.expression;
  return call?.arguments?.[0]?.properties?.find(({ name }) => name?.text === "handler");
}

/** The name of the function in `handler: getPost` or `handler: posts.get`. */
export function functionName(option: SyntaxNode): SyntaxNode | undefined {
  const { initializer } = option;
  return initializer?.name ?? initializer;
}

/** Names that start with "__@" are symbols, and those with "__#" are private. A real "__" is escaped. */
export const isStringName = (escapedName: string) => !/^__[@#]/.test(escapedName);

export const elementKind = (flags: number, names: { Optional: number; Rest: number; Variadic: number }) =>
  flags & names.Optional ? "optional" : flags & (names.Rest | names.Variadic) ? "rest" : "required";
