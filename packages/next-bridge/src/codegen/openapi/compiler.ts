import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { openTypeScript5 } from "./typescript-5";
import { openTypeScript7 } from "./typescript-7";

/** A type inside a compiler. Only the functions of the same `Compiler` can use it. */
export type Type = { readonly compilerType: never };

export type Kind =
  | "any"
  | "unknown"
  | "never"
  | "null"
  /** `undefined` and `void`. */
  | "undefined"
  | "symbol"
  | "bigint"
  | "string"
  | "number"
  | "boolean"
  /** Of a string, number, or boolean. */
  | "literal"
  | "union"
  | "intersection"
  | "object"
  /** The type `object`. */
  | "nonPrimitive"
  /** For example a type parameter. */
  | "other";

export type Property = {
  name: string;
  /** Written with `?`. */
  optional: boolean;
  type: Type;
  /** The JSDoc comment, without its tags. "" if there is none. */
  description(): string;
};

/** Where a type is declared. An interface can have declarations in several files, which are absolute. */
export type TypeName = { name: string; files: string[]; typeArguments: readonly Type[] };

/** `file` is absolute, and `line` is 1-based. Both are missing for a problem of the whole program. */
export type TypeProblem = { file?: string; line?: number; message: string };

/** What the converter needs from the TypeScript compiler. The versions 5 and 7 have different APIs. */
export type Compiler = {
  /** Whether types tell apart what may be null or undefined. */
  strictNullChecks: boolean;
  /** The errors in all files that the routes use, except for those of packages. */
  problems(): TypeProblem[];
  /** The exported value `name` of a root file. The description may also be at the option `handler`. */
  handler(file: string, name: string): { type: Type; description: string } | undefined;
  kind(type: Type): Kind;
  /** The same for two objects that are the same type. */
  id(type: Type): unknown;
  /** The value of a literal. */
  value(type: Type): string | number | boolean;
  /** The parts of a union or an intersection. */
  members(type: Type): readonly Type[];
  /** The public properties whose names are strings. */
  properties(type: Type): Property[];
  /** The value types of the index signatures, except for the one for symbols. */
  indexes(type: Type): Type[];
  /** The element type of an array, also of one with a brand, and of a class that extends Array. */
  element(type: Type): Type | undefined;
  tuple(type: Type): { type: Type; kind: "required" | "optional" | "rest" }[] | undefined;
  /** The result of a function, or of its last overload. */
  result(type: Type): Type | undefined;
  /** Whether it is a function or a class. */
  isFunction(type: Type): boolean;
  /** The `type X = ...` that it comes from. */
  alias(type: Type): TypeName | undefined;
  /** The class or interface that it is. */
  declared(type: Type): TypeName | undefined;
  /** For messages. */
  text(type: Type): string;
  /** TypeScript 7 is a process of its own, which would keep running. */
  close(): void;
};

/** Opens the TypeScript of the app in `root`, for the route files in `files`. All paths are absolute. */
export async function openCompiler(root: string, files: string[], tsconfigPath = "tsconfig.json"): Promise<Compiler> {
  const require = createRequire(join(root, "package.json"));
  let packageFile: string;
  try {
    packageFile = require.resolve("typescript/package.json");
  } catch {
    throw new Error(
      `next-bridge: the types of TypeScript routes are read with TypeScript, which is not installed in ${root}. ` +
        `Install ${supported}, then try again.`,
    );
  }
  const { version } = JSON.parse(readFileSync(packageFile, "utf8")) as { version: string };
  const [major = 0, minor = 0] = version.split(".").map(Number);
  if (major < 5 || (major === 5 && minor < 9) || (major === 7 && minor < 1)) {
    const fix =
      major === 7
        ? "Update it to 7.1 or later. It is the first version of TypeScript 7 with a stable API."
        : `Install ${supported}.`;
    throw new Error(
      `next-bridge: the types of TypeScript routes cannot be read with TypeScript ${version}, which is installed ` +
        `in ${root}. ${fix}`,
    );
  }
  const project = { root, files, config: resolve(root, tsconfigPath) };
  if (major >= 7) return openTypeScript7(require.resolve("typescript/sync"), project);
  return openTypeScript5(require("typescript"), project);
}

const supported = "TypeScript 5.9, 6.0, or 7.1 or later";
