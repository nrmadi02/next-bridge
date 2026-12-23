import { posix } from "node:path";
import type {
  FieldCheck,
  GoCheck,
  InputField,
  NamedRule,
  RouteIR,
  RuleCheck,
  SchemaImport,
  TypeDef,
  TypeId,
  TypeRef,
  ValidateRule,
  ValueCheck,
} from "./ir";
import { propertyKey, quote } from "./text";

/**
 * The content of manifest.validators.ts, as described at `Validators` in ir.ts. `operations` are
 * sorted. The schemas in `skipped` cannot be part of the browser bundle.
 */
export function emitValidators(
  operations: { id: string; route: RouteIR }[],
  types: Record<TypeId, TypeDef>,
  skipped: ReadonlySet<SchemaImport>,
): string {
  const goChecks = new GoChecks(types);
  const schemas = new Schemas();
  const checks = operations.flatMap(({ id, route }): [string, object][] => {
    const check = route.go ? goChecks.operation(route.go.request) : schemas.operation(route, skipped);
    return check ? [[id, check]] : [];
  });
  const validators = { version: 1, types: goChecks.types, operations: Object.fromEntries(checks) };
  return [
    'import type { Validators } from "next-go-bridge/client";\n',
    ...schemas.imports,
    `\nexport const validators: Validators = ${print(validators, "")};\n`,
  ].join("");
}

// ---------------------------------------------------------------------------
// TS
// ---------------------------------------------------------------------------

/** An expression in the output. */
class Code {
  constructor(readonly text: string) {}
}

class Schemas {
  readonly imports: string[] = [];
  /** Local names by import. They are numbered, because the names of exports can collide or be reserved. */
  private readonly names = new Map<string, string>();

  operation({ source, ts }: RouteIR, skipped: ReadonlySet<SchemaImport>): object | undefined {
    const check: Record<string, unknown> = {};
    const arrays = ts?.arrays;
    for (const option of ["params", "query", "body", "form"] as const) {
      const schema = ts?.schemas[option];
      if (schema?.from !== "import" || skipped.has(schema)) continue;
      const usesArrays = option === "query" || option === "form";
      if (usesArrays && arrays === "unknown") continue;
      const members = schema.members.map((name) => (propertyKey(name) === name ? `.${name}` : `[${quote(name)}]`));
      check[option] = new Code(this.use(source.file, schema) + members.join(""));
      if (usesArrays && arrays?.length) check.arrays = arrays;
    }
    return Object.keys(check).length > 0 ? { runtime: "ts", ...check } : undefined;
  }

  private use(file: string, schema: SchemaImport & { from: "import" }): string {
    const specifier = quote(rebase(file, schema.specifier));
    const imported = propertyKey(schema.export);
    const key = `${imported} ${specifier}`;
    let name = this.names.get(key);
    if (!name) {
      this.names.set(key, (name = `schema${this.names.size + 1}`));
      this.imports.push(`import { ${imported} as ${name} } from ${specifier};\n`);
    }
    return name;
  }
}

/** Changes a relative import of a route file into one of a file in .next-bridge/generated. */
function rebase(file: string, specifier: string): string {
  if (!/^\.\.?(\/|$)/.test(specifier)) return specifier;
  // Without the slash, "." in the folder "post" would become a path that also matches "post.ts".
  const folder = /(^|\/)\.\.?$/.test(specifier) ? "/" : "";
  return `../../${posix.join(posix.dirname(file), specifier + folder)}`;
}

// ---------------------------------------------------------------------------
// Go
// ---------------------------------------------------------------------------

class GoChecks {
  readonly types: ValueCheck[] = [];
  private readonly indexes = new Map<TypeId, number>();
  /** The indexes of the structs whose fields are not complete yet. */
  private readonly incomplete = new Set<number>();
  /** The named types around the current one, up to the nearest struct. */
  private open: TypeId[] = [];

  constructor(private readonly definitions: Record<TypeId, TypeDef>) {}

  operation(request: TypeRef): GoCheck | undefined {
    if (request.kind !== "request") return undefined;
    const check: GoCheck = { runtime: "go" };
    for (const source of ["path", "query", "form"] as const) {
      if (request[source].length > 0) check[source] = request[source].map((field) => this.field(field));
    }
    if (request.body) check.body = this.field(request.body);
    return Object.keys(check).length > 1 ? check : undefined;
  }

  private field(field: InputField): FieldCheck {
    const type = this.value(field.type);
    const pointer = field.pointer && type.kind !== "upload";
    // The rules of a quoted string are left out. Its value is a JSON string inside a string.
    const hasRules = !(field.quoted && type.kind === "string");
    const validate: ValidateRule[] = field.conditional ? [{ rule: "-" }] : field.validate;
    const rules = hasRules ? this.rules(validate, type, pointer) : [];
    return {
      name: field.name,
      type,
      ...(field.request.optional && { optional: true }),
      ...(pointer && { pointer: true }),
      ...(field.quoted && { quoted: true }),
      ...(rules.length > 0 && { rules }),
    };
  }

  private value(type: TypeRef): ValueCheck {
    switch (type.kind) {
      case "string":
      case "enum":
        return { kind: "string" };
      case "boolean":
      case "upload":
        return { kind: type.kind };
      case "integer":
        return { kind: "integer", format: type.format };
      case "float":
        // A json.Number can be sent as a number or as a string.
        return type.format === "json.Number" ? { kind: "unknown" } : { kind: "float", format: type.format };
      case "time":
      case "bytes":
      case "text":
        return { kind: "text" };
      case "array":
        return {
          kind: "array",
          items: this.value(type.items),
          ...(type.length !== undefined && { length: type.length }),
        };
      case "map":
        return { kind: "map", values: this.value(type.values) };
      case "nullable":
        return { kind: "nullable", type: this.value(type.type) };
      case "struct":
        return { kind: "struct", fields: type.fields.map((field) => this.field(field)) };
      case "ref":
        return this.named(type.id);
      default:
        return { kind: "unknown" };
    }
  }

  private named(id: TypeId): ValueCheck {
    const { type } = this.definitions[id]!;
    const open = this.open;
    if (type.kind !== "struct") {
      if (open.includes(id)) return { kind: "unknown" }; // type T []T
      this.open = [...open, id];
      const value = this.value(type);
      this.open = open;
      return value;
    }
    let index = this.indexes.get(id);
    if (index === undefined) {
      index = this.types.length;
      this.indexes.set(id, index);
      const struct: ValueCheck = { kind: "struct", fields: [] };
      this.types.push(struct); // before its fields, which may refer to it
      this.open = [];
      this.incomplete.add(index);
      for (const field of type.fields) struct.fields.push(this.field(field));
      this.incomplete.delete(index);
      this.open = open;
    }
    return { kind: "ref", type: index };
  }

  /**
   * Follows `traverseField` of go-playground/validator v10.30.1. `pointer` is whether the value is
   * behind a pointer.
   */
  private rules(rules: ValidateRule[], type: ValueCheck, pointer: boolean): RuleCheck[] {
    while (type.kind === "nullable") [type, pointer] = [type.type, true];
    if (["unknown", "text", "upload"].includes(type.kind)) return [];
    if (type.kind === "float" && type.format === "float32") return [];

    const checks: RuleCheck[] = [];
    /** Whether Go may have stopped at a rule that the browser does not know. Then it looks at nothing inside the value. */
    let mayHaveStopped = false;
    for (const [index, rule] of rules.entries()) {
      if ("anyOf" in rule) {
        const alternatives = rule.anyOf.map((alternative) => ruleCheck(alternative, type));
        if (alternatives.every((check) => check !== undefined)) checks.push({ rule: "anyOf", rules: alternatives });
        else mayHaveStopped = true;
        continue;
      }
      switch (rule.rule) {
        case "-":
        case "omitzero":
        case "nostructlevel":
        // The validator does not look at the fields of the struct either.
        case "structonly":
        // Only ends the rules of a key after "keys", but is also allowed at the end of a tag.
        case "endkeys":
          return [...checks, { rule: "stop" }];
        case "omitempty":
          if (!pointer && this.hasUnclearZero(type)) return [...checks, { rule: "stop" }];
          checks.push({ rule: "omitempty" });
          break;
        case "omitnil":
          if (type.kind === "map" || (type.kind === "array" && type.length === undefined)) {
            checks.push({ rule: "omitempty" });
          }
          break;
        case "required":
          // Always holds for a pointer, because the rules only run if there is a value. A nil list or map has no
          // elements that "dive" could report.
          if (pointer || type.kind === "map" || (type.kind === "array" && type.length === undefined)) break;
          if (!isStruct(type)) {
            mayHaveStopped = true;
            break;
          }
          // Go reports a zero struct itself, and nothing inside it.
          if (this.hasUnclearZero(type)) return [...checks, { rule: "stop" }];
          checks.push({ rule: "omitempty" });
          break;
        case "dive": {
          if (mayHaveStopped) return checks;
          const items = type.kind === "array" ? type.items : type.kind === "map" ? type.values : undefined;
          if (!items) return checks; // panics
          const behind = rules.slice(index + 1);
          const ofItems = elementRules(behind);
          // Without rules behind the keys, Go only follows one pointer to a struct.
          if (behind.length > 0 && ofItems.length === 0 && items.kind === "nullable" && items.type.kind === "nullable") return checks;
          const inner = this.rules(ofItems, items, false);
          if (inner.length > 0 || isStruct(items)) checks.push({ rule: "dive", rules: inner });
          return checks;
        }
        default: {
          const check = ruleCheck(rule, type);
          if (check) checks.push(check);
          else mayHaveStopped = true;
        }
      }
    }
    if (mayHaveStopped && isStruct(type)) checks.push({ rule: "stop" });
    return checks;
  }

  /**
   * Whether a value can be zero in Go without looking like it in the request, such as the time
   * "0001-01-01T00:00:00Z". A struct and an array are zero if everything in them is.
   */
  private hasUnclearZero(type: ValueCheck): boolean {
    if (type.kind === "ref") {
      if (this.incomplete.has(type.type)) return true;
      type = this.types[type.type]!;
    }
    if (type.kind === "array") return type.length !== undefined;
    if (type.kind !== "struct") return false;
    return type.fields.some(
      ({ type, pointer, quoted }) =>
        !pointer &&
        (quoted ||
          type.kind === "text" ||
          type.kind === "unknown" ||
          (type.kind === "float" && type.format === "float32") ||
          this.hasUnclearZero(type)),
    );
  }
}

const isStruct = (type: ValueCheck): boolean =>
  type.kind === "nullable" ? isStruct(type.type) : type.kind === "struct" || type.kind === "ref";

/** The rules behind "dive", without those of the keys. */
function elementRules(rules: ValidateRule[]): ValidateRule[] {
  const isRule = (rule: ValidateRule | undefined, name: string) => rule !== undefined && "rule" in rule && rule.rule === name;
  if (!isRule(rules[0], "keys")) return rules;
  const end = rules.findIndex((rule) => isRule(rule, "endkeys"));
  return end < 0 ? [] : rules.slice(end + 1);
}

/** A rule for the value itself, or undefined if the browser cannot repeat it for this type. */
function ruleCheck({ rule, param }: NamedRule, type: ValueCheck): RuleCheck | undefined {
  const { kind } = type;
  switch (rule) {
    case "min":
    case "max":
    case "len":
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const number = param === undefined ? undefined : readNumber(param, type);
      return number === undefined ? undefined : { rule, param: number };
    }
    case "oneof": {
      if (kind !== "string" && kind !== "integer") return undefined;
      // "\S" of Go only excludes ASCII whitespace, and not "\v".
      const values = param?.match(/'[^']*'|[^\t\n\f\r ]+/g)?.map((value) => value.replaceAll("'", ""));
      return values && { rule, values: [...new Set(values)] };
    }
    case "uuid":
    case "email":
      return kind === "string" ? { rule } : undefined;
    default:
      return undefined;
  }
}

/** Reads the parameter of a rule. Notations that JavaScript would read differently, such as "010", are left out. */
function readNumber(param: string, type: ValueCheck): number | undefined {
  if (type.kind === "float") {
    const number = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(param) ? Number(param) : NaN;
    return Number.isFinite(number) ? number : undefined;
  }
  if (!["string", "integer", "array", "map"].includes(type.kind)) return undefined;
  // The validator panics on a negative number for an unsigned type.
  const pattern = type.kind === "integer" && type.format.startsWith("uint") ? /^(0|[1-9]\d*)$/ : /^(0|-?[1-9]\d*)$/;
  const number = pattern.test(param) ? Number(param) : NaN;
  return Number.isSafeInteger(number) ? number : undefined;
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

/** Prints a value as TypeScript, on one line if that is short. */
function print(value: unknown, indent: string): string {
  const line = printLine(value);
  if (line.length + indent.length <= 110 || typeof value !== "object" || value === null || value instanceof Code) {
    return line;
  }
  const inner = `${indent}  `;
  const members = Array.isArray(value)
    ? value.map((item) => print(item, inner))
    : Object.entries(value).map(([key, item]) => `${propertyKey(key)}: ${print(item, inner)}`);
  const [open, close] = Array.isArray(value) ? ["[", "]"] : ["{", "}"];
  return `${open}\n${members.map((member) => `${inner}${member},\n`).join("")}${indent}${close}`;
}

function printLine(value: unknown): string {
  if (value instanceof Code) return value.text;
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(printLine).join(", ")}]`;
  const members = Object.entries(value).map(([key, item]) => `${propertyKey(key)}: ${printLine(item)}`);
  return members.length > 0 ? `{ ${members.join(", ")} }` : "{}";
}
