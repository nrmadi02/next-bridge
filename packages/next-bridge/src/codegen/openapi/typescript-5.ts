import type ts from "typescript";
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

/** TypeScript 5 and 6. */
export function openTypeScript5(ts: typeof import("typescript"), project: Project): Compiler {
  const problemOf = ({ file, start = 0, code, messageText }: ts.Diagnostic): TypeProblem => ({
    ...(file && { file: file.fileName, line: file.getLineAndCharacterOfPosition(start).line + 1 }),
    message: `TS${code}: ${ts.flattenDiagnosticMessageText(messageText, "\n")}`,
  });

  const unreadable: ts.Diagnostic[] = [];
  const config = ts.getParsedCommandLineOfConfigFile(project.config, undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => void unreadable.push(diagnostic),
  });
  if (!config) {
    const reasons = unreadable.map((item) => problemOf(item).message).join(" ");
    throw new Error(`next-bridge: ${project.config} cannot be read. ${reasons}`);
  }

  const options = { ...config.options, noEmit: true, incremental: false };
  const program = ts.createProgram(rootFiles(project, config.fileNames), options);
  const checker = program.getTypeChecker();

  // `Type` is opaque for the converter.
  const open = (type: Type) => type as unknown as ts.Type;
  const wrap = (type: ts.Type) => type as unknown as Type;
  const target = (symbol: ts.Symbol) => (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol);

  const descriptionOf = (symbol: ts.Symbol | undefined) => (symbol ? plainText(symbol.getDocumentationComment(checker)) : "");
  const describeHandler = (symbol: ts.Symbol): string => {
    const option = findHandlerOption(symbol.valueDeclaration as unknown as SyntaxNode | undefined);
    const own = descriptionOf(symbol);
    if (own || !option) return own;
    const name = functionName(option) as unknown as ts.Node | undefined;
    const fn = name
      ? checker.getSymbolAtLocation(name)
      : checker.getShorthandAssignmentValueSymbol(option as unknown as ts.Node);
    return (
      descriptionOf(checker.getSymbolAtLocation(option.name as unknown as ts.Node)) || descriptionOf(fn && target(fn))
    );
  };

  const nameOf = (symbol: ts.Symbol, typeArguments: readonly ts.Type[] = []): TypeName => {
    const declarations = symbol.declarations ?? [];
    const [declaration] = declarations;
    // `export default interface Post` is called "default".
    const name = symbol.name === "default" && declaration && ts.getNameOfDeclaration(declaration);
    return {
      name: name && ts.isIdentifier(name) ? name.text : symbol.name,
      files: declarations.map((item) => item.getSourceFile().fileName),
      typeArguments: typeArguments.map(wrap),
    };
  };
  const isThis = (type: ts.Type) => (type as { isThisType?: boolean }).isThisType === true;
  const isReference = (type: ts.Type): type is ts.TypeReference =>
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0;

  return {
    strictNullChecks: options.strictNullChecks ?? options.strict ?? Number.parseInt(ts.version) >= 6,
    problems: () => {
      const files = program.getSourceFiles().filter(({ fileName }) => !isInPackage(fileName));
      return [
        ...config.errors,
        ...program.getGlobalDiagnostics(),
        ...files.flatMap((file) => [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]),
      ]
        .filter(({ category, reportsUnnecessary }) => category === ts.DiagnosticCategory.Error && !reportsUnnecessary)
        .map(problemOf);
    },
    handler: (file, name) => {
      const source = program.getSourceFile(file);
      const module = source && checker.getSymbolAtLocation(source);
      const found = module && checker.getExportsOfModule(module).find((symbol) => symbol.name === name);
      if (!found) return undefined;
      const symbol = target(found);
      return { type: wrap(checker.getTypeOfSymbol(symbol)), description: descriptionOf(found) || describeHandler(symbol) };
    },
    kind: (type) => kindOf(open(type).flags, ts.TypeFlags),
    id: (type) => type,
    value: (type) => {
      const literal = open(type);
      if (literal.flags & ts.TypeFlags.BooleanLiteral) return checker.typeToString(literal) === "true";
      return (literal as ts.StringLiteralType | ts.NumberLiteralType).value;
    },
    members: (type) => (open(type) as ts.UnionOrIntersectionType).types.map(wrap),
    properties: (type) =>
      checker
        .getPropertiesOfType(open(type))
        .filter(({ escapedName, valueDeclaration }) => {
          const modifiers = valueDeclaration ? ts.getCombinedModifierFlags(valueDeclaration) : 0;
          return isStringName(escapedName as string) && !(modifiers & ts.ModifierFlags.NonPublicAccessibilityModifier);
        })
        .map((symbol) => ({
          name: symbol.name,
          optional: (symbol.flags & ts.SymbolFlags.Optional) !== 0,
          type: wrap(checker.getTypeOfSymbol(symbol)),
          description: () => descriptionOf(symbol),
        })),
    indexes: (type) =>
      checker
        .getIndexInfosOfType(open(type))
        .filter(({ keyType }) => kindOf(keyType.flags, ts.TypeFlags) !== "symbol")
        .map((info) => wrap(info.type)),
    element: (type) => {
      const array = open(type);
      if (checker.isArrayType(array)) return wrap(checker.getTypeArguments(array as ts.TypeReference)[0]!);
      if (!(array.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) || checker.isTupleType(array)) return undefined;
      const item = checker.isArrayLikeType(array) ? array.getNumberIndexType() : undefined;
      return item && wrap(item);
    },
    tuple: (type) => {
      const tuple = open(type);
      if (!checker.isTupleType(tuple)) return undefined;
      const { elementFlags } = (tuple as ts.TupleTypeReference).target;
      return checker.getTypeArguments(tuple as ts.TupleTypeReference).map((element, index) => ({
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
      const { aliasSymbol, aliasTypeArguments } = open(type);
      return aliasSymbol && nameOf(aliasSymbol, aliasTypeArguments);
    },
    declared: (type) => {
      const object = open(type);
      const symbol = object.getSymbol();
      if (!symbol || !(symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface))) return undefined;
      const typeArguments = isReference(object) ? checker.getTypeArguments(object).filter((item) => !isThis(item)) : [];
      return nameOf(symbol, typeArguments);
    },
    text: (type) => checker.typeToString(open(type)),
    close: () => {},
  };
}

/** Writes links like TypeScript 7: `{@link Post}` becomes "Post", and `{@link Post the post}` "the post". */
function plainText(parts: ts.SymbolDisplayPart[]): string {
  let text = "";
  let link: { name: string; text: string } | undefined;
  for (const part of parts) {
    if (part.kind === "link") {
      // The first part is "{@link ", and the last one is "}".
      if (link) text += linkText(link);
      link = link ? undefined : { name: "", text: "" };
    } else if (!link) text += part.text;
    else if (part.kind === "linkName") link.name += part.text;
    else link.text += part.text;
  }
  return text;
}

function linkText({ name, text }: { name: string; text: string }): string {
  if (name) return text.trim() || name;
  const [, url, label = ""] = /^\s*(\w+:\/\/\S+)\s*(.*)$/s.exec(text) ?? [];
  return url ? (label ? `${label.trim()} (${url})` : url) : text.trim();
}
