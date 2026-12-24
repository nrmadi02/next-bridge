import type { FieldCheck, GoCheck, RuleCheck, ValueCheck } from "../codegen/ir";
import type { ValidationIssue } from "./errors";

// This repeats what the Go SDK does with an input: first bind.go and body.go, then the rules of
// go-playground/validator. It must never reject an input that Go accepts.

/** What the server will receive. */
export type Wire = {
  /** Decoded. An absent optional catch-all has no key. */
  params: Record<string, string | string[]>;
  query: URLSearchParams;
  /** From `wireForm`. */
  form: [name: string, value: string | File][];
  /** The JSON that will be sent. */
  body: string | undefined;
};

/**
 * A value as Go has it after decoding. A struct is a list of its fields, and a map a list of entries.
 * `undefined` is nil, or a value that is not checked.
 */
type Value = undefined | string | boolean | bigint | number | Value[];

/** The same limit as in Go. */
const maxIssues = 1000;

/** What JSON must have for each kind. All other kinds accept everything. */
const jsonTypes: Partial<Record<ValueCheck["kind"], string>> = {
  string: "a string",
  text: "a string",
  boolean: "a boolean",
  integer: "a number",
  float: "a number",
  array: "an array",
  map: "an object",
  struct: "an object",
};

/** Repeats what multipart encoding and the servers change. Does not read the files. */
export function wireForm(form: FormData): Wire["form"] {
  const entries: Wire["form"] = [];
  for (const [key, value] of form) {
    const name = crlf(key);
    if (typeof value === "string") {
      entries.push([name, crlf(value)]);
      continue;
    }
    // The servers remove folders. An <input type="file"> without a file has no name and content.
    const filename = value.name.slice(value.name.lastIndexOf("/") + 1);
    if (!filename && !value.size) continue;
    const unchanged = value.type && filename === value.name;
    entries.push([name, unchanged ? value : new File([value], filename, { type: value.type || "application/octet-stream" })]);
  }
  return entries;
}

const crlf = (text: string) => text.replace(/\r\n?|\n/g, "\r\n");

/** Go does not run the rules if a field is missing or mistyped. With `all`, they run for the other fields. */
export function checkGo(check: GoCheck, types: ValueCheck[], wire: Wire, all = false): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  /** The paths that phase 1 rejected. */
  let rejected = new Set<string>();

  function report(path: string, message: string): undefined {
    if (issues.length < maxIssues && !rejected.has(path)) issues.push({ path, message });
  }

  function resolve(type: ValueCheck): ValueCheck {
    return type.kind === "ref" ? resolve(types[type.type] ?? { kind: "unknown" }) : type;
  }

  // Phase 1: decode, and collect missing and mistyped fields.

  function missing(field: FieldCheck, path: string): Value {
    return field.optional ? zero(field) : report(path, "is required");
  }

  function zero(field: { type: ValueCheck; pointer?: true }): Value {
    const type = resolve(field.type);
    if (field.pointer) return undefined;
    switch (type.kind) {
      case "string":
        return "";
      case "boolean":
        return false;
      case "integer":
      case "float":
        return 0;
      case "array":
        return type.length === undefined ? undefined : Array.from({ length: type.length }, () => zero({ type: type.items }));
      case "struct":
        return type.fields.map(zero);
    }
    return undefined;
  }

  /** Path, query, and form. Without values, a list is nil if `nil` is true, and empty otherwise. */
  function fromTexts(field: FieldCheck, values: (string | File)[], nil?: boolean): Value {
    const type = resolve(field.type);
    if (type.kind === "array") {
      if (nil && !values.length) return undefined;
      return values.map((value, i) => fromText(type.items, value, `${field.name}.${i}`));
    }
    return values.length ? fromText(type, values[0]!, field.name) : missing(field, field.name);
  }

  function fromText(check: ValueCheck, value: string | File, path: string): Value {
    const type = resolve(check);
    if (type.kind === "nullable") return fromText(type.type, value, path);
    if (typeof value === "string") return type.kind === "upload" ? report(path, "expected a file") : literal(type, value, path);
    return jsonTypes[type.kind] && report(path, "expected a text, not a file");
  }

  function fromJSON(field: Pick<FieldCheck, "type" | "pointer" | "quoted">, value: unknown, path: string): Value {
    const type = resolve(field.type);
    if (type.kind === "nullable") return fromJSON({ type: type.type, pointer: true }, value, path);
    const { quoted } = field;
    const expected = quoted ? "a string" : jsonTypes[type.kind];
    if (!expected || (value === null && field.pointer)) return undefined;
    if (value === null) return report(path, "must not be null");
    const got =
      value instanceof JSONNumber ? "a number"
      : Array.isArray(value) ? "an array"
      : typeof value === "object" ? "an object"
      : `a ${typeof value}`;
    if (got !== expected) return report(path, `expected ${expected}, got ${got}`);

    switch (type.kind) {
      case "array": {
        const { items, length } = type;
        const list = value as unknown[];
        if (length !== undefined && list.length !== length) report(path, `expected ${length} items, got ${list.length}`);
        return list.slice(0, length).map((item, i) => fromJSON({ type: items }, item, `${path}.${i}`));
      }
      case "map": {
        // Names that differ only in lone surrogates are the same in Go. The last one counts.
        const entries = new Map(Object.entries(value as object).map(([name, item]) => [wellFormed(name), item as unknown]));
        return [...entries].map(([name, item]) => [name, fromJSON({ type: type.values }, item, `${path}.${name}`)]);
      }
      case "struct":
        return type.fields.map((field) => {
          const at = `${path}.${field.name}`;
          const object = value as Record<string, unknown>;
          return Object.hasOwn(object, field.name) ? fromJSON(field, object[field.name], at) : missing(field, at);
        });
    }
    let text = value instanceof JSONNumber ? value.text : wellFormed(String(value));
    if (quoted && type.kind === "string") {
      try {
        if (text[0] !== '"') throw 0;
        text = wellFormed(JSON.parse(text) as string);
      } catch {
        return report(path, "expected a string that contains a JSON string");
      }
    }
    return literal(type, text, path);
  }

  /** Numbers and booleans have the same notation everywhere. */
  function literal(type: ValueCheck, text: string, path: string): Value {
    const isNumber = /^-?(0|[1-9]\d*)(\.\d+)?(e[+-]?\d+)?$/i.test(text);
    switch (type.kind) {
      case "string":
        return text;
      case "boolean":
        return text === "true" || (text !== "false" && report(path, "expected true or false"));
      case "integer": {
        const { format } = type;
        const float = Number(text);
        const plain = /^-?\d+$/.test(text);
        if (!isNumber || (!plain && Number.isFinite(float) && !Number.isInteger(float))) {
          return report(path, "expected an integer");
        }
        // Go accepts other notations, such as "1e3", only up to 2^53.
        if (plain || Math.abs(float) <= 2 ** 53) {
          const integer = BigInt(plain ? text : float);
          const bits = Number(/\d+/.exec(format) ?? 64);
          if (integer === (format[0] === "u" ? BigInt.asUintN(bits, integer) : BigInt.asIntN(bits, integer))) return integer;
        }
        return report(path, `is out of range for ${format}`);
      }
      case "float": {
        if (!isNumber) return report(path, "expected a number");
        const float = Number(text);
        // Go rounds the text directly to a float32. Below this limit, the result can be finite.
        const max = type.format === "float32" ? 3.4028235677973366e38 : Number.MAX_VALUE;
        return Math.abs(float) > max ? report(path, `is out of range for ${type.format}`) : float;
      }
    }
    return undefined;
  }

  // Phase 2: run the rules.

  function isZero({ type: check, pointer }: { type: ValueCheck; pointer?: true }, value: Value): boolean {
    const type = resolve(check);
    // For a value that is not checked, this only skips rules.
    if (value === undefined) return true;
    if (pointer) return false;
    switch (type.kind) {
      case "array":
        return type.length !== undefined && (value as Value[]).every((item) => isZero({ type: type.items }, item));
      case "struct":
        return type.fields.every((field, i) => isZero(field, (value as Value[])[i]));
      case "map":
      case "nullable":
        return false;
    }
    return !value;
  }

  function validate(field: { type: ValueCheck; pointer?: true; rules?: RuleCheck[] }, value: Value, path: string): void {
    const type = resolve(field.type);
    const { pointer, rules = [] } = field;
    if (type.kind === "nullable") return validate({ type: type.type, pointer: true, rules }, value, path);
    // A nil pointer or a value that is not checked. Only a list or map can be nil by itself.
    if (value === undefined && (pointer || (type.kind !== "array" && type.kind !== "map"))) return;

    for (const rule of rules) {
      if (rule.rule === "stop" || (rule.rule === "omitempty" && isZero({ type, pointer }, value))) return;
      if (rule.rule === "dive") {
        const { rules } = rule;
        if (type.kind === "array") {
          (value as Value[] | undefined)?.forEach((item, i) => validate({ type: type.items, rules }, item, `${path}.${i}`));
        } else if (type.kind === "map") {
          for (const [name, item] of (value ?? []) as [string, Value][]) validate({ type: type.values, rules }, item, `${path}.${name}`);
        }
        return;
      }
      if (!holds(rule, type, value)) return report(path, `must satisfy the rule ${describe(rule)}`);
    }
    if (type.kind === "struct") type.fields.forEach((field, i) => validate(field, (value as Value[])[i], `${path}.${field.name}`));
  }

  try {
    const { path = [], query = [], form = [], body } = check;
    const { params } = wire;
    const values = [
      ...path.map((field) => fromTexts(field, Object.hasOwn(params, field.name) ? [params[field.name]!].flat() : [])),
      ...query.map((field) => fromTexts(field, wire.query.getAll(field.name), field.optional)),
      ...form.map((field) =>
        fromTexts(field, wire.form.filter(([name]) => name === field.name).map(([, value]) => value), field.optional),
      ),
    ];
    if (body) values.push(wire.body ? fromJSON(body, parse(wire.body), body.name) : missing(body, body.name));
    rejected = new Set(issues.map(({ path }) => path));
    if (all || !issues.length) {
      [...path, ...query, ...form, ...(body ? [body] : [])].forEach((field, i) => validate(field, values[i], field.name));
    }
    return issues;
  } catch (error) {
    // The input is nested too deeply for the stack, so only the server can check it.
    if (error instanceof RangeError) return [];
    throw error;
  }
}

/** A number in JSON. Go reads its text, which `JSON.rawJSON` can give more digits than a number has. */
class JSONNumber {
  constructor(readonly text: string) {}
}

function parse(json: string): unknown {
  return JSON.parse(json, (_name, value: unknown, context?: { source?: string }) =>
    typeof value === "number" ? new JSONNumber(context?.source ?? String(value)) : value,
  );
}

/** Go replaces lone surrogates. */
const wellFormed = (text: string) => text.replace(/\p{Surrogate}/gu, "\ufffd");

/** Rules that are not known hold. */
function holds(rule: RuleCheck, type: ValueCheck, value: Value): boolean {
  switch (rule.rule) {
    case "anyOf":
      return rule.rules.some((alternative) => holds(alternative, type, value));
    case "oneof":
      return rule.values.includes(String(value));
    case "uuid":
      return /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/.test(value as string);
    case "email":
      return (value as string).includes("@");
  }
  const size = sizeOf(type, value);
  if (size === undefined) return true;
  switch (rule.rule) {
    case "min":
    case "gte":
      return size >= rule.param;
    case "max":
    case "lte":
      return size <= rule.param;
    case "gt":
      return size > rule.param;
    case "lt":
      return size < rule.param;
    case "len":
      return size == rule.param; // also equal if one of them is a bigint
  }
  return true;
}

function sizeOf(type: ValueCheck, value: Value): number | bigint | undefined {
  switch (type.kind) {
    case "integer":
    case "float":
      return value as number | bigint;
    case "string":
      // A pair of surrogates is one code point.
      return (value as string).replace(/[\ud800-\udbff][\udc00-\udfff]/g, "_").length;
    case "array":
    case "map":
      return value ? (value as Value[]).length : 0;
  }
  return undefined;
}

function describe(rule: RuleCheck): string {
  if (rule.rule === "anyOf") return rule.rules.map(describe).join("|");
  if (rule.rule === "oneof") return `oneof=${rule.values.map((value) => (/^\S+$/.test(value) ? value : `'${value}'`)).join(" ")}`;
  return "param" in rule ? `${rule.rule}=${rule.param}` : rule.rule;
}
