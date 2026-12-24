import type { InputField, IntegerFormat, NamedRule, RouteIR, ScanResult, StructField, TypeDef, TypeId, TypeRef, ValidateRule } from "../ir";
import { compare } from "../text";
import type { ApiSchemas, JsonSchema, NamedSchema, OperationSchemas, SchemaField } from "./types";

/**
 * Describes the Go routes of a scan without errors. The result does not depend on the order of the routes.
 *
 * A schema never rejects what the server accepts. So a rule of a `validate` tag is left out if
 * JSON Schema cannot say the same, or if it does not always run. Responses have no rules, because the
 * server does not check them. But a type with constants is an enum there, as for the client, although a handler
 * can also send its empty value.
 */
export function goSchemas({ routes, types }: Pick<ScanResult, "routes" | "types">): ApiSchemas {
  const sorted = routes
    .filter((route) => route.go)
    .map((route) => ({ id: [...route.namespace, route.name].join("."), route }))
    .sort((a, b) => compare(a.id, b.id));
  /** The structs whose rules do not run everywhere. The schema of a struct is shared, so it has none then. */
  const lenient = new Set<TypeId>();
  for (;;) {
    const { size } = lenient;
    const builder = new Builder(types, lenient);
    const operations = new Map(sorted.map(({ id, route }) => [id, builder.operation(route)]));
    // A struct can turn out to be lenient after its schema was made, which also affects the structs in it.
    if (lenient.size === size) return { operations, named: builder.named(), warnings: [] };
  }
}

type Direction = NonNullable<NamedSchema["direction"]>;

/** Where a value is, and which rules apply to it. */
type Context = {
  direction: Direction;
  /** From a path, query, or form. */
  text: boolean;
  /** The value is behind a pointer that is not nil. */
  pointer?: boolean;
  /** Undefined if Go does not look at the value. Then the rules inside a struct do not run either. */
  rules: ValidateRule[] | undefined;
};

/** What a `validate` tag means for one value. */
type Chain = {
  /** The rules for the value itself that always have to hold. */
  own: NamedRule[];
  /** The rules for the elements of a list or map, as in `Context`. */
  items: ValidateRule[] | undefined;
  /** Whether the rules inside a struct always run. */
  inside: boolean;
};

class Builder {
  /** The schemas of named types. */
  private readonly schemas = { request: new Map<TypeId, JsonSchema>(), response: new Map<TypeId, JsonSchema>() };
  /** All references. They have the id of the type until `named` is called. */
  private readonly refs: { schema: JsonSchema; id: TypeId; direction: Direction; owner: TypeId | undefined }[] = [];
  /** The named type whose schema is being made. */
  private owner: TypeId | undefined;

  constructor(
    private readonly types: Record<TypeId, TypeDef>,
    private readonly lenient: Set<TypeId>,
  ) {}

  operation({ go, description }: RouteIR): OperationSchemas {
    const { request, response, errors } = go!;
    const input = request.kind === "request" ? request : { path: [], query: [], form: [], body: null };
    const hasOutput = response.kind !== "empty" && response.kind !== "file";
    return {
      ...(description && { description }),
      params: input.path.map((field) => this.input(field)),
      query: input.query.map((field) => this.input(field, true)),
      form: input.form.map((field) => this.input(field, true)),
      ...(input.body && {
        body: { schema: this.field(input.body, "request", true), required: !input.body.request.optional },
      }),
      ...(hasOutput && { output: this.output(response) }),
      errors: errors.map(({ code, data }) => ({ code, ...(data.kind !== "empty" && { data: this.output(data) }) })),
    };
  }

  /** The schemas of all named types that the operations use, and the final keys in all references to them. */
  named(): ApiSchemas["named"] {
    const { request, response } = this.schemas;
    const differing = new Set(
      [...request].filter(([id, schema]) => response.has(id) && !isEqual(schema, response.get(id))).map(([id]) => id),
    );
    for (let size = -1; size < differing.size; ) {
      size = differing.size;
      for (const { id, owner } of this.refs) {
        if (owner !== undefined && differing.has(id) && request.has(owner) && response.has(owner)) differing.add(owner);
      }
    }
    const keyOf = (id: TypeId, direction: Direction) => (differing.has(id) ? `${id} (${direction})` : id);
    for (const { schema, id, direction } of this.refs) schema.$ref = keyOf(id, direction);

    const named: [string, NamedSchema][] = [];
    for (const direction of ["request", "response"] as const) {
      for (const [id, schema] of this.schemas[direction]) {
        const isSplit = differing.has(id);
        if (!isSplit && direction === "response" && request.has(id)) continue;
        const def = this.types[id]!;
        const entry = { name: typeName(def, this.types), folder: def.package, ...(isSplit && { direction }), schema };
        named.push([keyOf(id, direction), entry]);
      }
    }
    return new Map(named.sort(([a], [b]) => compare(a, b)));
  }

  /** A path parameter, or a field of a query or form. */
  private input(field: InputField, mayBeMissing = false): SchemaField {
    // An empty list has no key in a query or form, so the server takes a missing one as empty.
    const isList = mayBeMissing && this.isList(field.type);
    return {
      name: field.name,
      schema: this.fieldType(field, "request", true, true),
      required: !field.request.optional && !isList,
      ...(field.description && { description: field.description }),
    };
  }

  private output(type: TypeRef): JsonSchema {
    return this.value(type, { direction: "response", text: false, rules: undefined });
  }

  /** The body or a property. `inside` is whether the rules in the struct of the property run. */
  private field(field: InputField | StructField, direction: Direction, inside: boolean): JsonSchema {
    const schema = this.fieldType(field, direction, inside, false);
    // It may be next to a reference, as OpenAPI 3.1 allows.
    if (field.description) schema.description = field.description;
    return schema;
  }

  private fieldType(field: InputField | StructField, direction: Direction, inside: boolean, text: boolean): JsonSchema {
    const { pointer } = field;
    const presence = direction === "request" ? field.request : (field as StructField).response;
    const rules = direction === "request" && inside && !field.conditional ? field.validate : undefined;
    let schema: JsonSchema;
    // The rules of a quoted value are for what is in the string.
    if (field.quoted) schema = { type: "string" };
    // The type of the caller does not have the empty string here, but the tag allows it.
    else if (direction === "response" && !pointer && !presence.optional && allowsEmpty(field)) schema = { type: "string" };
    else schema = this.value(field.type, { direction, text, pointer, rules });
    return presence.nullable ? nullable(schema) : schema;
  }

  /** Always returns a new object. */
  private value(type: TypeRef, context: Context): JsonSchema {
    const { direction, text } = context;
    switch (type.kind) {
      case "nullable":
        return nullable(this.value(type.type, { ...context, pointer: true }));
      case "ref": {
        const { type: definition } = this.types[type.id]!;
        // The rules belong to the field, so the shared schema cannot have them.
        if (definition.kind !== "struct" && context.rules?.length) return this.value(definition, context);
        if (definition.kind === "struct" && direction === "request" && !this.chain(type, context).inside) {
          this.lenient.add(type.id);
        }
        return this.reference(type.id, direction);
      }
      case "string":
        return this.withRules({ type: "string" }, type, context);
      case "enum":
        // In a request, only a oneof rule restricts the value, not the constants of a type.
        if (direction === "request") return this.withRules({ type: "string" }, type, context);
        return { type: "string", enum: type.values };
      case "boolean":
        return { type: "boolean" };
      case "integer":
        return this.withRules({ type: "integer", ...integers[type.format] }, type, context);
      case "float":
        if (type.format === "json.Number") return { type: direction === "request" ? ["number", "string"] : "number" };
        // The rules of a float32 compare the rounded value.
        if (type.format === "float32") return { type: "number", format: "float" };
        return this.withRules({ type: "number", format: "double" }, type, context);
      case "time":
        return { type: "string", format: "date-time" };
      case "bytes":
        return { type: "string", contentEncoding: "base64" };
      case "text":
        return { type: "string" };
      case "unknown":
        return {};
      case "upload":
        return { type: "string", format: "binary" };
      case "array": {
        const { length } = type;
        const items = this.value(type.items, { direction, text, rules: this.chain(type, context).items });
        const size = length !== undefined && { minItems: length, maxItems: length };
        return this.withRules({ type: "array", items, ...size }, type, context);
      }
      case "map": {
        const values = this.value(type.values, { direction, text, rules: this.chain(type, context).items });
        return this.withRules({ type: "object", additionalProperties: values }, type, context);
      }
      case "struct":
        return this.struct(type.fields, direction, this.chain(type, context).inside);
      case "empty":
      case "file":
      case "request":
        throw new Error(`next-bridge: a Go type of kind "${type.kind}" is not supported here.`);
    }
  }

  private struct(fields: StructField[], direction: Direction, inside: boolean): JsonSchema {
    const sorted = [...fields].sort((a, b) => compare(a.name, b.name));
    const required = sorted.filter((field) => !field[direction].optional).map((field) => field.name);
    return {
      type: "object",
      properties: Object.fromEntries(sorted.map((field) => [field.name, this.field(field, direction, inside)])),
      ...(required.length > 0 && { required }),
    };
  }

  private reference(id: TypeId, direction: Direction): JsonSchema {
    const schema: JsonSchema = { $ref: id };
    this.refs.push({ schema, id, direction, owner: this.owner });
    const schemas = this.schemas[direction];
    if (!schemas.has(id)) {
      const { owner } = this;
      this.owner = id;
      schemas.set(id, {}); // before its fields, which may refer to it
      const { type } = this.types[id]!;
      const rules = type.kind === "struct" && !this.lenient.has(id) ? [] : undefined;
      schemas.set(id, this.value(type, { direction, text: false, rules }));
      this.owner = owner;
    }
    return schema;
  }

  private isList(type: TypeRef): boolean {
    if (type.kind === "ref") return this.isList(this.types[type.id]!.type);
    return type.kind === "map" || (type.kind === "array" && type.length === undefined);
  }

  /**
   * Follows `traverseField` of go-playground/validator v10.30.1. A rule that is not known here can only
   * reject a value. So the others still have to hold, unless one of them ends the chain before.
   */
  private chain(type: TypeRef, { rules, pointer, text }: Context): Chain {
    const own: NamedRule[] = [];
    if (!rules) return { own, items: undefined, inside: false };
    const isList = this.isList(type);
    let mayBeSkipped = false;
    for (const [index, rule] of rules.entries()) {
      if ("anyOf" in rule) continue;
      switch (rule.rule) {
        case "-":
        case "omitzero":
        case "structonly":
        case "nostructlevel":
        case "endkeys":
          return { own, items: undefined, inside: false };
        case "omitempty":
          // A list or map is only skipped if it is nil. JSON cannot send that, but an empty list in a URL or form can.
          if (isList) mayBeSkipped = text;
          // A pointer is only skipped if it is nil, which is null or a missing field. Without one, an empty value
          // passes, whatever comes next.
          else if (!pointer) return { own, items: undefined, inside: false };
          break;
        case "omitnil":
          mayBeSkipped ||= isList && text;
          break;
        case "dive":
          return { own, items: elementRules(rules.slice(index + 1), type), inside: false };
        default:
          if (!mayBeSkipped) own.push(rule);
      }
    }
    return { own, items: undefined, inside: true };
  }

  private withRules(schema: JsonSchema, type: TypeRef, context: Context): JsonSchema {
    for (const rule of this.chain(type, context).own) addRule(schema, rule, type);
    return schema;
  }
}

const integers: Record<IntegerFormat, JsonSchema> = {
  int: { format: "int64" },
  int8: { minimum: -128, maximum: 127 },
  int16: { minimum: -32768, maximum: 32767 },
  int32: { format: "int32", minimum: -2147483648, maximum: 2147483647 },
  // The limits of 64 bits are not exact as a number in JavaScript.
  int64: { format: "int64" },
  uint: { format: "uint64", minimum: 0 },
  uint8: { minimum: 0, maximum: 255 },
  uint16: { minimum: 0, maximum: 65535 },
  uint32: { minimum: 0, maximum: 4294967295 },
  uint64: { format: "uint64", minimum: 0 },
};

function nullable(schema: JsonSchema): JsonSchema {
  const { type, anyOf } = schema;
  if (Object.keys(schema).length === 0) return schema;
  if (Array.isArray(anyOf)) return schema; // a pointer to a pointer
  if (type === undefined || schema.enum) return { anyOf: [schema, { type: "null" }] };
  return { ...schema, type: [...new Set([type, "null"].flat())] };
}

/** Whether the field has a oneof rule that an empty string does not have to satisfy. */
const allowsEmpty = ({ type, validate }: InputField): boolean =>
  type.kind === "enum" && validate.some((rule) => "rule" in rule && ["omitempty", "omitzero"].includes(rule.rule));

/** The rules behind "dive" for the elements of `type`, without those of the keys. */
function elementRules(rules: ValidateRule[], type: TypeRef): ValidateRule[] | undefined {
  const named = (name: string) => (rule: ValidateRule) => "rule" in rule && rule.rule === name;
  if (!rules[0] || !named("keys")(rules[0])) return rules;
  const end = rules.findIndex(named("endkeys"));
  const behind = end < 0 ? [] : rules.slice(end + 1);
  // Without rules behind the keys, Go only looks at a struct, and only behind one pointer.
  const values = type.kind === "map" ? type.values : undefined;
  if (behind.length === 0 && values?.kind === "nullable" && values.type.kind === "nullable") return undefined;
  return behind;
}

/** Adds what a rule means for the type. Does nothing if JSON Schema cannot say the same. */
function addRule(schema: JsonSchema, { rule, param }: NamedRule, type: TypeRef): void {
  const isString = type.kind === "string" || type.kind === "enum";
  switch (rule) {
    case "uuid":
    case "email":
      if (isString) schema.format ??= rule;
      return;
    case "oneof": {
      const values = oneofValues(param, type);
      if (values?.length) schema.enum ??= values;
      return;
    }
  }
  const limit = param === undefined ? undefined : readNumber(param, type);
  if (limit === undefined) return;

  const isFloat = type.kind === "float";
  const size = isString ? "Length" : type.kind === "array" ? "Items" : type.kind === "map" ? "Properties" : undefined;
  const atLeast = (value: number, exclusive = false) => {
    if (size && value <= 0) return;
    const keyword = size ? `min${size}` : exclusive ? "exclusiveMinimum" : "minimum";
    schema[keyword] = Math.max(value, (schema[keyword] as number | undefined) ?? -Infinity);
  };
  const atMost = (value: number, exclusive = false) => {
    if (size && value < 0) return; // nothing is that short, and the keyword would not be valid
    const keyword = size ? `max${size}` : exclusive ? "exclusiveMaximum" : "maximum";
    schema[keyword] = Math.min(value, (schema[keyword] as number | undefined) ?? Infinity);
  };
  switch (rule) {
    case "min":
    case "gte":
      return atLeast(limit);
    case "max":
    case "lte":
      return atMost(limit);
    case "gt":
      return isFloat ? atLeast(limit, true) : atLeast(limit + 1);
    case "lt":
      return isFloat ? atMost(limit, true) : atMost(limit - 1);
    case "len":
      atLeast(limit);
      return atMost(limit);
  }
}

/** Reads the parameter of a limit like emit-validators.ts, which leaves out notations such as "010". */
function readNumber(param: string, type: TypeRef): number | undefined {
  if (type.kind === "float") {
    const number = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(param) ? Number(param) : NaN;
    return Number.isFinite(number) ? number : undefined;
  }
  if (!["string", "enum", "integer", "array", "map"].includes(type.kind)) return undefined;
  const number = /^(0|-?[1-9]\d*)$/.test(param) ? Number(param) : NaN;
  return Number.isSafeInteger(number) ? number : undefined;
}

function oneofValues(param: string | undefined, type: TypeRef): string[] | number[] | undefined {
  // "\S" of Go only excludes ASCII whitespace, and not "\v".
  const values = param?.match(/'[^']*'|[^\t\n\f\r ]+/g)?.map((value) => value.replaceAll("'", ""));
  if (type.kind === "string" || type.kind === "enum") return values && [...new Set(values)];
  if (type.kind !== "integer" || !values) return undefined;
  // Go compares the text, so no integer equals "01". One that is not exact in JavaScript could be written differently.
  const numbers = values.filter((value) => /^(0|-?[1-9]\d*)$/.test(value)).map(Number);
  return numbers.every(Number.isSafeInteger) ? [...new Set(numbers)] : undefined;
}

const isEqual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** `Page[Post]` becomes `PagePost`, as in types.d.ts. */
const typeName = ({ name, typeArgs = [] }: TypeDef, types: Record<TypeId, TypeDef>): string =>
  [name, ...typeArgs.map((arg) => capitalize(argumentName(arg, types)))].join("");

function argumentName(type: TypeRef, types: Record<TypeId, TypeDef>): string {
  switch (type.kind) {
    case "ref":
      return typeName(types[type.id]!, types);
    case "integer":
      return type.format;
    case "float":
      return type.format === "json.Number" ? "float64" : type.format;
    case "array":
      return `${argumentName(type.items, types)}Array`;
    case "map":
      return `${argumentName(type.values, types)}Map`;
    case "nullable":
      return `${argumentName(type.type, types)}OrNull`;
    default:
      return type.kind;
  }
}

const capitalize = (text: string) => text.replace(/^./u, (first) => first.toUpperCase());
