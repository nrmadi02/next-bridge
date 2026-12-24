import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { Compiler, Type, TypeName, TypeProblem } from "./compiler";
import {
  elementKind,
  findHandlerOption,
  functionName,
  isInPackage,
  isStringName,
  kindOf,
  type Project,
  rootFiles,
  type SyntaxNode,
} from "./project";

// The parts of "typescript/sync" that are used here. This package is built with TypeScript 5, which does not have them.

type Flags = Record<string, number>;
type Handle = { path: string; kind: number; resolve(): SyntaxNode | undefined };
type Symbol7 = {
  name: string;
  escapedName: string;
  flags: number;
  declarations: readonly Handle[];
  valueDeclaration?: Handle;
};
type Type7 = {
  id: number;
  flags: number;
  value?: string | number | boolean;
  isThisType?: boolean;
  isTypeReference(): boolean;
  getTypes(): readonly Type7[];
  getTarget(): { elementFlags: readonly number[] };
  getSymbol(): Symbol7 | undefined;
  getAliasSymbol(): Symbol7 | undefined;
  getAliasTypeArguments(): readonly Type7[];
  getNumberIndexType(): Type7 | undefined;
  getCallSignatures(): readonly { getReturnType(): Type7 }[];
  getConstructSignatures(): readonly unknown[];
};
type Diagnostic7 = {
  fileName?: string;
  startPosition?: { line: number };
  code: number;
  category: number;
  reportsUnnecessary?: boolean;
};
type Checker7 = {
  getSymbolOfSourceFile(file: string): Symbol7 | undefined;
  getExportsOfModule(symbol: Symbol7): readonly Symbol7[];
  getAliasedSymbol(symbol: Symbol7): Symbol7;
  getSymbolAtLocation(node: SyntaxNode): Symbol7 | undefined;
  getShorthandAssignmentValueSymbol(node: SyntaxNode): Symbol7 | undefined;
  getDocumentationCommentOfSymbol(symbol: Symbol7): string;
  getTypeOfSymbol(symbol: Symbol7): Type7;
  getPropertiesOfType(type: Type7): readonly Symbol7[];
  getIndexInfosOfType(type: Type7): readonly { keyType: Type7; valueType: Type7 }[];
  getTypeArguments(type: Type7): readonly Type7[];
  isArrayType(type: Type7): boolean;
  isTupleType(type: Type7): boolean;
  isArrayLikeType(type: Type7): boolean;
  typeToString(type: Type7): string;
};
type Program7 = {
  getProject(): { checker: Checker7 };
  getSourceFileNames(): readonly string[];
  getGlobalDiagnostics(): readonly Diagnostic7[];
  getSyntacticDiagnostics(files: readonly string[]): readonly Diagnostic7[];
  getSemanticDiagnostics(files: readonly string[]): readonly Diagnostic7[];
};
type Options = { strict?: boolean; strictNullChecks?: boolean };
type TypeScript7 = {
  API: new (options: { cwd: string }) => {
    parseConfigFile(file: string): { fileNames: string[]; options: Options; errors: Diagnostic7[] };
    createProgram(files: string[], options: Options & { noEmit: boolean; incremental: boolean }): Program7;
    close(): void;
  };
  flattenDiagnosticMessage(diagnostic: Diagnostic7, newLine: string): string;
  TypeFlags: Flags;
  SymbolFlags: Flags;
  ElementFlags: { Optional: number; Rest: number; Variadic: number };
  DiagnosticCategory: Flags;
};
type Ast7 = {
  SyntaxKind: Flags;
  ModifierFlags: Flags;
  getCombinedModifierFlags(node: SyntaxNode): number;
};

/** TypeScript 7.1 and later. `entry` is the file of "typescript/sync". */
export async function openTypeScript7(entry: string, project: Project): Promise<Compiler> {
  const ts: TypeScript7 = await import(pathToFileURL(entry).href);
  const ast: Ast7 = await import(pathToFileURL(createRequire(entry).resolve("typescript/ast")).href);
  const api = new ts.API({ cwd: project.root });
  try {
    return readProgram(ts, ast, api, project);
  } catch (error) {
    api.close();
    throw error;
  }
}

function readProgram(ts: TypeScript7, ast: Ast7, api: InstanceType<TypeScript7["API"]>, project: Project): Compiler {
  const problemOf = (diagnostic: Diagnostic7): TypeProblem => ({
    ...(diagnostic.fileName && { file: diagnostic.fileName, line: (diagnostic.startPosition?.line ?? 0) + 1 }),
    message: `TS${diagnostic.code}: ${ts.flattenDiagnosticMessage(diagnostic, "\n")}`,
  });

  const config = api.parseConfigFile(project.config);
  const program = api.createProgram(rootFiles(project, config.fileNames), {
    ...config.options,
    noEmit: true,
    incremental: false,
  });
  const { checker } = program.getProject();
  const fileNames = program.getSourceFileNames();
  // A declaration only has a path in lower case if the file system ignores the case.
  const realNames = new Map(fileNames.flatMap((file) => [[file, file], [file.toLowerCase(), file]]));

  // `Type` is opaque for the converter.
  const open = (type: Type) => type as unknown as Type7;
  const wrap = (type: Type7) => type as unknown as Type;
  const target = (symbol: Symbol7) => (symbol.flags & ts.SymbolFlags.Alias! ? checker.getAliasedSymbol(symbol) : symbol);

  const descriptionOf = (symbol: Symbol7 | undefined) => (symbol ? checker.getDocumentationCommentOfSymbol(symbol) : "");
  const describeHandler = (symbol: Symbol7): string => {
    const own = descriptionOf(symbol);
    const option = own ? undefined : findHandlerOption(symbol.valueDeclaration?.resolve());
    if (!option) return own;
    const name = functionName(option);
    const fn = name ? checker.getSymbolAtLocation(name) : checker.getShorthandAssignmentValueSymbol(option);
    return descriptionOf(checker.getSymbolAtLocation(option.name!)) || descriptionOf(fn && target(fn));
  };

  /** Only a class can have private members. Finding out reads the file, so the others are not looked at. */
  const memberKinds = ["PropertyDeclaration", "Parameter", "GetAccessor", "SetAccessor"].map((name) => ast.SyntaxKind[name]);
  const isPrivate = ({ valueDeclaration }: Symbol7): boolean => {
    if (!valueDeclaration || !memberKinds.includes(valueDeclaration.kind)) return false;
    const node = valueDeclaration.resolve();
    const { Private, Protected } = ast.ModifierFlags;
    return node !== undefined && (ast.getCombinedModifierFlags(node) & (Private! | Protected!)) !== 0;
  };

  const nameOf = (symbol: Symbol7, typeArguments: readonly Type7[]): TypeName => {
    const { declarations } = symbol;
    // `export default interface Post` is called "default".
    const name = symbol.name === "default" ? declarations[0]?.resolve()?.name?.text : undefined;
    return {
      name: name ?? symbol.name,
      files: declarations.map(({ path }) => realNames.get(path) ?? path),
      typeArguments: typeArguments.map(wrap),
    };
  };

  return {
    strictNullChecks: config.options.strictNullChecks ?? config.options.strict ?? true,
    problems: () => {
      const files = fileNames.filter((file) => !isInPackage(file));
      return [
        ...config.errors,
        ...program.getGlobalDiagnostics(),
        ...program.getSyntacticDiagnostics(files),
        ...program.getSemanticDiagnostics(files),
      ]
        .filter(({ category, reportsUnnecessary }) => category === ts.DiagnosticCategory.Error && !reportsUnnecessary)
        .map(problemOf);
    },
    handler: (file, name) => {
      const module = checker.getSymbolOfSourceFile(file);
      const found = module && checker.getExportsOfModule(module).find((symbol) => symbol.name === name);
      if (!found) return undefined;
      const symbol = target(found);
      return { type: wrap(checker.getTypeOfSymbol(symbol)), description: descriptionOf(found) || describeHandler(symbol) };
    },
    kind: (type) => kindOf(open(type).flags, ts.TypeFlags),
    id: (type) => open(type).id,
    value: (type) => open(type).value!,
    members: (type) => open(type).getTypes().map(wrap),
    properties: (type) =>
      checker
        .getPropertiesOfType(open(type))
        .filter((symbol) => isStringName(symbol.escapedName) && !isPrivate(symbol))
        .map((symbol) => ({
          name: symbol.name,
          optional: (symbol.flags & ts.SymbolFlags.Optional!) !== 0,
          type: wrap(checker.getTypeOfSymbol(symbol)),
          description: () => descriptionOf(symbol),
        })),
    indexes: (type) =>
      checker
        .getIndexInfosOfType(open(type))
        .filter(({ keyType }) => kindOf(keyType.flags, ts.TypeFlags) !== "symbol")
        .map(({ valueType }) => wrap(valueType)),
    element: (type) => {
      const array = open(type);
      if (checker.isArrayType(array)) return wrap(checker.getTypeArguments(array)[0]!);
      if (!(array.flags & (ts.TypeFlags.Object! | ts.TypeFlags.Intersection!)) || checker.isTupleType(array)) return undefined;
      const item = checker.isArrayLikeType(array) ? array.getNumberIndexType() : undefined;
      return item && wrap(item);
    },
    tuple: (type) => {
      const tuple = open(type);
      if (!checker.isTupleType(tuple)) return undefined;
      const { elementFlags } = tuple.getTarget();
      return checker.getTypeArguments(tuple).map((element, index) => ({
        type: wrap(element),
        kind: elementKind(elementFlags[index]!, ts.ElementFlags),
      }));
    },
    result: (type) => {
      const signature = open(type).getCallSignatures().at(-1);
      return signature && wrap(signature.getReturnType());
    },
    isFunction: (type) => open(type).getCallSignatures().length > 0 || open(type).getConstructSignatures().length > 0,
    alias: (type) => {
      const symbol = open(type).getAliasSymbol();
      return symbol && nameOf(symbol, open(type).getAliasTypeArguments());
    },
    declared: (type) => {
      const object = open(type);
      const symbol = object.getSymbol();
      if (!symbol || !(symbol.flags & (ts.SymbolFlags.Class! | ts.SymbolFlags.Interface!))) return undefined;
      return nameOf(symbol, object.isTypeReference() ? checker.getTypeArguments(object).filter((item) => !item.isThisType) : []);
    },
    text: (type) => checker.typeToString(open(type)),
    close: () => api.close(),
  };
}
