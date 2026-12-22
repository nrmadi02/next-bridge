import { parse } from "@babel/parser";
import * as t from "@babel/types";
import { type Edit, append, applyEdits, eolOf, findProperty } from "./edit";

const module = "next-go-bridge/config";
const wrapper = "withNextBridge";

export type NextConfigOptions = {
  /** Whether the file is TypeScript. */
  typescript: boolean;
  /** Whether to turn on `experimental.goRoutes`. */
  goRoutes: boolean;
};

/**
 * Wraps the config in `withNextBridge`. Returns the same text if that is already done, and undefined
 * if the file does not simply export an object.
 */
export function editNextConfig(source: string, options: NextConfigOptions): string | undefined {
  const result = edit(source, options);
  // Never write something that this would change again, or that does not parse.
  return result === undefined || edit(result, options) === result ? result : undefined;
}

function edit(source: string, { typescript, goRoutes }: NextConfigOptions): string | undefined {
  let file: t.File;
  try {
    file = parse(source, { sourceType: "unambiguous", plugins: typescript ? ["typescript"] : [] });
  } catch {
    return undefined;
  }
  const { body } = file.program;
  const exported = findExport(body);
  if (!exported) return undefined;
  const { value } = exported;
  const name = findWrapper(body);
  const target = resolve(file, value);

  if (name === undefined) {
    // The name may be used for something else.
    if (target?.type !== "ObjectExpression" || source.includes(wrapper)) return undefined;
    const option = goRoutes ? enableGoRoutes(source, target) : [];
    if (!option) return undefined;
    return applyEdits(source, [
      importWrapper(source, body, exported),
      ...option,
      { at: value.start!, text: `${wrapper}(` },
      { at: value.end!, text: ")" },
    ]);
  }

  // The user wrapped it, maybe in a way that is not clear from here. That is fine if nothing is missing.
  if (!goRoutes) return source;
  if (target?.type !== "CallExpression" || !t.isIdentifier(target.callee, { name })) return undefined;
  const [argument] = target.arguments;
  if (!argument) {
    const at = source.lastIndexOf(")", target.end! - 1);
    return applyEdits(source, [{ at, text: "{ experimental: { goRoutes: true } }" }]);
  }
  const config = t.isExpression(argument) ? resolve(file, argument) : undefined;
  const option = config?.type === "ObjectExpression" ? enableGoRoutes(source, config) : undefined;
  return option && applyEdits(source, option);
}

type Export = { value: t.Expression; esm: boolean };

/** The value of `export default` or `module.exports`. */
function findExport(body: t.Statement[]): Export | undefined {
  const values = body.flatMap((statement) => {
    if (statement.type === "ExportDefaultDeclaration") {
      return t.isExpression(statement.declaration) ? [{ value: statement.declaration, esm: true }] : [];
    }
    if (
      statement.type === "ExpressionStatement" &&
      t.isAssignmentExpression(statement.expression, { operator: "=" }) &&
      t.matchesPattern(statement.expression.left, "module.exports")
    ) {
      return [{ value: statement.expression.right, esm: false }];
    }
    return [];
  });
  return values.length === 1 ? values[0] : undefined;
}

/** What the file calls `withNextBridge`, if it imports it. */
function findWrapper(body: t.Statement[]): string | undefined {
  for (const statement of body) {
    if (statement.type === "ImportDeclaration" && statement.source.value === module) {
      for (const specifier of statement.specifiers) {
        if (specifier.type === "ImportSpecifier" && t.isIdentifier(specifier.imported, { name: wrapper })) {
          return specifier.local.name;
        }
      }
    }
    if (statement.type !== "VariableDeclaration") continue;
    for (const { id, init } of statement.declarations) {
      if (id.type !== "ObjectPattern" || !isRequire(init) || !t.isStringLiteral(init.arguments[0], { value: module })) continue;
      for (const property of id.properties) {
        if (property.type === "ObjectProperty" && t.isIdentifier(property.key, { name: wrapper }) && t.isIdentifier(property.value)) {
          return property.value.name;
        }
      }
    }
  }
  return undefined;
}

const isObjectMethod = (node: t.Node): boolean =>
  node.type === "MemberExpression" && t.isIdentifier(node.object, { name: "Object" });

const isRequire = (node: t.Node | null | undefined): node is t.CallExpression =>
  t.isCallExpression(node) && t.isIdentifier(node.callee, { name: "require" });

/** Follows a variable to its value. Undefined if the value is not clear. */
function resolve(file: t.File, expression: t.Expression): t.Expression | undefined {
  const value = unwrap(expression);
  if (value.type !== "Identifier") return value;
  const declared = file.program.body
    .flatMap((statement) => (statement.type === "VariableDeclaration" ? statement.declarations : []))
    .filter(({ id }) => t.isIdentifier(id, { name: value.name }));
  if (declared.length !== 1 || !declared[0]!.init) return undefined;

  let changed = false;
  t.traverseFast(file, (node) => {
    // For example Object.assign(config, ...).
    if (node.type === "CallExpression" && isObjectMethod(node.callee) && t.isIdentifier(node.arguments[0], { name: value.name })) {
      changed = true;
    }
    if (node.type !== "AssignmentExpression") return;
    let { left }: { left: t.Node } = node;
    while (left.type === "MemberExpression") left = left.object;
    if (t.isIdentifier(left, { name: value.name })) changed = true;
  });
  return changed ? undefined : unwrap(declared[0]!.init);
}

/** Removes `as`, `satisfies` and similar, which only matter to TypeScript. */
function unwrap(node: t.Expression): t.Expression {
  while (node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression" || node.type === "TSNonNullExpression") {
    node = node.expression;
  }
  return node;
}

function enableGoRoutes(source: string, config: t.ObjectExpression): Edit[] | undefined {
  const experimental = findProperty(config, "experimental");
  // A spread after it, or one that may contain it, can have other experimental options.
  const from = experimental ? config.properties.indexOf(experimental) : 0;
  if (config.properties.slice(from).some(({ type }) => type === "SpreadElement")) return undefined;
  if (!experimental) return append(source, config, "experimental: { goRoutes: true }", true);

  const options = experimental.type === "ObjectProperty" && t.isExpression(experimental.value) && unwrap(experimental.value);
  if (!options || options.type !== "ObjectExpression") return undefined;
  const option = findProperty(options, "goRoutes");
  if (!option) return append(source, options, "goRoutes: true", true);
  return option.type === "ObjectProperty" && t.isBooleanLiteral(option.value, { value: true }) ? [] : undefined;
}

/** Adds the import after the other ones, in the style of the file. */
function importWrapper(source: string, body: t.Statement[], { value, esm }: Export): Edit {
  const eol = eolOf(source);
  const existing = body.filter((statement) =>
    esm
      ? statement.type === "ImportDeclaration"
      : statement.end! < value.start! && statement.type === "VariableDeclaration" && statement.declarations.every(({ init }) => isRequire(init)),
  );
  const last = existing.at(-1);
  const quote = /["']/.exec(last ? source.slice(last.start!, last.end!) : source)?.[0] ?? '"';
  const semicolon = source[(last ?? body.at(-1)!).end! - 1] === ";" ? ";" : "";
  const path = `${quote}${module}${quote}`;
  const text = (esm ? `import { ${wrapper} } from ${path}` : `const { ${wrapper} } = require(${path})`) + semicolon;
  if (last) {
    const end = source.indexOf("\n", last.end!);
    if (end === -1) return { at: source.length, text: eol + text };
    return { at: source[end - 1] === "\r" ? end - 1 : end, text: eol + text };
  }

  // Comments right above the first statement belong to it, except for `// @ts-check`.
  let at = body[0]!.start!;
  for (const comment of body[0]!.leadingComments?.toReversed() ?? []) {
    if (/\n\s*\n/.test(source.slice(comment.end!, at)) || /^\s*@ts-(no)?check/.test(comment.value)) break;
    at = comment.start!;
  }
  return { at, text: `${text}${eol}${eol}` };
}
