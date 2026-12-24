import { relative } from "node:path";
import { compare } from "../text";
import type { Compiler, Kind, Property, Type, TypeName } from "./compiler";
import { isInPackage } from "./project";
import type { JsonSchema, NamedSchema, SchemaField } from "./types";

/** A type whose schema is being written. It gets a key if it has a name, or if it contains itself. */
type Active = { key?: string; type: Type };

/** More types than this inside each other, or versions of one generic type, means that they never end. */
const MAX_DEPTH = 50;
const MAX_VERSIONS = 5;

/**
 * Turns types into JSON Schemas of what `JSON.stringify` makes of their values. The rules are those of `Jsonify`.
 * All lists are sorted, because every version of the compiler has an order of its own.
 */
export class Converter {
  readonly named = new Map<string, NamedSchema>();
  readonly warnings = new Set<string>();
  private readonly finished = new Map<unknown, JsonSchema>();
  private readonly active = new Map<unknown, Active>();
  /** The declarations of the named types in `active`. */
  private versions: string[] = [];
  /** How many types without a name are around the current one. */
  private depth = 0;

  /** The file of the operation that is being read, relative to `root`. */
  routeFile = "";

  /**
   * Whether the type of an input is being read. There, `unknown` often comes from a schema that does not tell its
   * type, such as `z.coerce.number()`. A handler that returns it says so on purpose.
   */
  isInput = false;

  /** Paths in the result are relative to `root`. */
  constructor(
    private readonly compiler: Compiler,
    private readonly root: string,
  ) {}

  /** `undefined` if JSON leaves the value out. `where` is for warnings, and names a recursive type without a name. */
  schema(type: Type, where: string[]): JsonSchema | undefined {
    const parts = this.parts(type).filter(({ kind, type }) => !this.isOmitted(type, kind));
    if (parts.length === 0) return undefined;
    // Every value is possible, whatever else is in the union.
    const open = parts.find(({ kind }) => kind === "any") ?? parts.find(({ kind }) => kind === "unknown");
    if (open) return open.kind === "any" || this.isInput ? this.unreadable(type, where) : {};
    if (this.compiler.kind(type) === "union") return this.structure(type, where, () => this.union(parts, where));
    return this.single(type, parts[0]!.kind, where);
  }

  /** The fields of `params`, `query`, or `form`. */
  fields(type: Type, where: string[], isForm = false): SchemaField[] {
    const members = this.parts(type);
    const fields = new Map<string, { schemas: JsonSchema[]; required: number; description: string }>();
    for (const member of members) {
      const indexes = member.kind === "object" ? this.compiler.indexes(member.type) : [];
      if (member.kind === "any" || indexes.some((index) => !this.isNever(index))) {
        this.warn(where, "accepts names that are not listed in the schema, so they are missing in the document");
      }
      if (member.kind !== "object" && member.kind !== "intersection") continue;
      for (const { name, optional, type, description } of this.compiler.properties(member.type)) {
        const schema = isForm ? this.formSchema(type, [...where, name]) : this.schema(type, [...where, name]);
        if (!schema) continue;
        const field = fields.get(name) ?? { schemas: [], required: 0, description: "" };
        field.schemas.push(schema);
        if (!optional && !this.mayBeOmitted(type)) field.required++;
        field.description ||= description();
        fields.set(name, field);
      }
    }
    return [...fields]
      .sort(([a], [b]) => compare(a, b))
      .map(([name, { schemas, required, description }]) => ({
        name,
        schema: anyOf(schemas),
        // The members of a union can have different fields.
        required: required === members.length,
        ...(description && { description }),
      }));
  }

  /** Whether the value can be `undefined`, or something else that JSON leaves out. */
  mayBeOmitted(type: Type): boolean {
    return this.parts(type).some(({ kind, type }) => this.isOmitted(type, kind));
  }

  /** Only a form can have files. */
  private formSchema(type: Type, where: string[]): JsonSchema | undefined {
    const schemas: JsonSchema[] = [];
    const rest = this.parts(type).filter(({ type }) => {
      const element = this.compiler.element(type);
      const areFiles = element && this.parts(element).every(({ type }) => this.isFile(type));
      if (this.isFile(type)) schemas.push(binary);
      else if (areFiles) schemas.push({ type: "array", items: binary });
      else return true;
      return false;
    });
    if (schemas.length === 0) return this.schema(type, where);
    for (const part of rest) {
      const schema = this.schema(part.type, where);
      if (schema) schemas.push(schema);
    }
    return anyOf(schemas);
  }

  /** The members of a union, or the type itself. */
  private parts(type: Type): { type: Type; kind: Kind }[] {
    const kind = this.compiler.kind(type);
    if (kind !== "union") return [{ type, kind }];
    return this.compiler.members(type).flatMap((member) => this.parts(member));
  }

  private isOmitted(type: Type, kind: Kind): boolean {
    if (kind === "undefined" || kind === "symbol") return true;
    return (kind === "object" || kind === "intersection") && this.compiler.isFunction(type);
  }

  private isNever = (type: Type) => this.compiler.kind(type) === "never";

  /** An app can have its own type called `Date`, and packages can add to the one of the platform. */
  private isDate(type: Type): boolean {
    const declared = this.compiler.declared(type);
    return declared?.name === "Date" && declared.files.some((file) => platformTypes.test(file));
  }

  private hasMethods(properties: Property[], ...names: string[]): boolean {
    const has = (name: string) => properties.some((property) => property.name === name && this.compiler.isFunction(property.type));
    return names.every(has);
  }

  /** `File` and `Blob`, and the type of `z.file()`, which is another one. */
  private isFile(type: Type, properties = this.compiler.kind(type) === "object" ? this.compiler.properties(type) : []): boolean {
    return this.hasMethods(properties, "arrayBuffer", "slice", "stream", "text");
  }

  private union(parts: { type: Type; kind: Kind }[], where: string[]): JsonSchema {
    const schemas: JsonSchema[] = [];
    const literals = new Map<string, Set<string | number | boolean>>();
    for (const { type, kind } of parts) {
      if (kind === "literal") {
        const value = this.compiler.value(type);
        literals.set(typeof value, (literals.get(typeof value) ?? new Set()).add(value));
      } else if (kind === "bigint") {
        // Never arrives, because JSON.stringify throws.
        this.warn(where, 'can be a "bigint", which JSON cannot represent');
      } else {
        schemas.push(this.single(type, kind, where));
      }
    }
    for (const [type, values] of literals) schemas.push(enumeration(type, [...values]));
    return schemas.length > 0 ? anyOf(schemas) : {};
  }

  /** Everything but a union. */
  private single(type: Type, kind: Kind, where: string[]): JsonSchema {
    switch (kind) {
      case "string":
      case "number":
      case "boolean":
        return { type: kind };
      case "null":
        return { type: "null" };
      case "literal": {
        const value = this.compiler.value(type);
        return enumeration(typeof value, [value]);
      }
      case "never":
        return { not: {} };
      case "object":
      case "intersection":
        return this.structure(type, where, () => this.object(type, kind, where));
      default:
        return this.unreadable(type, where);
    }
  }

  private unreadable(type: Type, where: string[]): JsonSchema {
    this.warn(where, `has the type "${this.compiler.text(type)}", so the document accepts every value`);
    return {};
  }

  private warn([operation, ...path]: string[], message: string): void {
    this.warnings.add(`${[operation, path.join(".")].filter(Boolean).join(" ")} ${message}`);
  }

  /** Writes a type that can contain others, and refers to it instead if it is named or contains itself. */
  private structure(type: Type, where: string[], write: () => JsonSchema): JsonSchema {
    const id = this.compiler.id(type);
    const finished = this.finished.get(id);
    if (finished) return finished;

    const outer = this.active.get(id);
    if (outer) {
      if (!outer.key && this.hasBetterName(outer)) return write();
      outer.key ??= this.reserve(this.nameOf(type), where);
      return { $ref: outer.key };
    }

    if (this.depth >= MAX_DEPTH) return this.endless(type, where);
    const active: Active = { type };
    this.active.set(id, active);
    this.depth++;
    let schema = write();
    this.depth--;
    this.active.delete(id);
    if (active.key) {
      this.named.get(active.key)!.schema = schema;
      schema = { $ref: active.key };
    }
    this.finished.set(id, schema);
    return schema;
  }

  /**
   * In `type Json = string | Json[]`, not the array should get a name, but the union in it. So a type that
   * contains itself is written again if that leads to a better one. This also makes the result independent of
   * where the compiler starts in a union.
   */
  private hasBetterName(outer: Active): boolean {
    const rank = ({ key, type }: Active) => (key || this.nameOf(type) ? 2 : this.compiler.element(type) ? 0 : 1);
    const stack = [...this.active.values()];
    return stack.slice(stack.indexOf(outer) + 1).some((inner) => rank(inner) > rank(outer));
  }

  private endless(type: Type, where: string[]): JsonSchema {
    const text = this.compiler.text(type);
    this.warn(where, `contains ever larger versions of the type "${text}", so the document accepts every value there`);
    return {};
  }

  private object(type: Type, kind: Kind, where: string[]): JsonSchema {
    const { compiler } = this;
    if (this.isDate(type)) return { type: "string", format: "date-time" };
    const element = compiler.element(type);
    if (element) return { type: "array", ...(this.isNever(element) ? { maxItems: 0 } : { items: this.element(element, where) }) };
    const tuple = compiler.tuple(type);
    if (tuple) return this.tuple(tuple, where);
    if (kind === "intersection") {
      // `string & { brand: ... }`, for example from `z.string().brand()`.
      const objects: Kind[] = ["object", "intersection", "nonPrimitive", "other"];
      const value = compiler.members(type).find((member) => !objects.includes(compiler.kind(member)));
      if (value) return this.schema(value, where) ?? {};
      if (compiler.members(type).some((member) => this.isDate(member))) return { type: "string", format: "date-time" };
    }

    const properties = compiler.properties(type);
    if (this.isFile(type, properties)) return this.unreadable(type, where);
    const toJSON = properties.find(({ name, optional }) => name === "toJSON" && !optional);
    const result = toJSON && compiler.result(toJSON.type);
    if (result) return this.schema(result, where) ?? {};
    // The entries of a Map or a Set are not properties, so JSON does not have them.
    if (this.hasMethods(properties, "entries", "forEach", "has", "keys", "values")) return { type: "object" };

    const name = this.nameOf(type);
    if (!name) return this.properties(type, properties, where);

    const declaration = `${name.file}#${name.declared}`;
    if (this.versions.filter((other) => other === declaration).length >= MAX_VERSIONS) return this.endless(type, where);
    const { depth, versions } = this;
    this.depth = 0;
    this.versions = [...versions, declaration];
    const active = this.active.get(compiler.id(type))!;
    active.key = this.reserve(name, where);
    const schema = this.properties(type, properties, [name.name]);
    this.depth = depth;
    this.versions = versions;
    return schema;
  }

  private properties(type: Type, list: Property[], where: string[]): JsonSchema {
    const properties: [name: string, schema: JsonSchema][] = [];
    const required: string[] = [];
    for (const { name, optional, type, description } of [...list].sort((a, b) => compare(a.name, b.name))) {
      const schema = this.schema(type, [...where, name]);
      if (!schema) continue;
      const text = description();
      properties.push([name, text ? { ...schema, description: text } : schema]);
      if (!optional && !this.mayBeOmitted(type)) required.push(name);
    }
    const others = this.compiler
      .indexes(type)
      // `Record<string, never>` is the type of `z.object({})`, which ignores other names.
      .filter((index) => !this.isNever(index))
      .map((index) => this.schema(index, [...where, "[key]"]))
      .filter((schema) => schema !== undefined);
    return {
      type: "object",
      ...(properties.length > 0 && { properties: Object.fromEntries(properties) }),
      ...(required.length > 0 && { required }),
      ...(others.length > 0 && { additionalProperties: anyOf(others) }),
    };
  }

  /** What JSON leaves out of an object is null in an array. */
  private element(type: Type, where: string[]): JsonSchema {
    const item = [...where.slice(0, -1), `${where.at(-1)}[]`];
    const schema = this.schema(type, item);
    if (!schema) return { type: "null" };
    return this.mayBeOmitted(type) ? anyOf([schema, { type: "null" }]) : schema;
  }

  private tuple(elements: { type: Type; kind: "required" | "optional" | "rest" }[], where: string[]): JsonSchema {
    const rest = elements.findIndex(({ kind }) => kind === "rest");
    const schemas = elements.map(({ type, kind }) => {
      const schema = this.element(type, where);
      // `undefined` can also be passed.
      return kind === "optional" ? anyOf([schema, { type: "null" }]) : schema;
    });
    const fixed = rest === -1 ? schemas : schemas.slice(0, rest);
    const minItems = elements.filter(({ kind }) => kind === "required").length;
    return {
      type: "array",
      ...(fixed.length > 0 && { prefixItems: fixed }),
      // Behind the rest element, positions are not known.
      ...(rest !== -1 && { items: anyOf(schemas.slice(rest)) }),
      ...(minItems > 0 && { minItems }),
      ...(rest === -1 && { maxItems: elements.length }),
    };
  }

  /** `name` is for the document, and `id` also tells apart type arguments with the same name. */
  private nameOf(type: Type): { name: string; id: string; declared: string; file: string } | undefined {
    const alias = this.compiler.alias(type);
    // `Omit<Post, "id">` and the types of schemas come from generic types in packages, which say nothing.
    const usable = alias && (alias.typeArguments.length === 0 || !alias.files.some(isInPackage));
    const name = usable ? this.withArguments(alias) : undefined;
    // An array is declared as `Array`.
    return name ?? (this.compiler.element(type) ? undefined : this.withArguments(this.compiler.declared(type)));
  }

  /** `Page<Post>` is called `PagePost`, as in Go. */
  private withArguments(type: TypeName | undefined): ReturnType<Converter["nameOf"]> {
    // An interface can be declared in several files.
    const [file] = type?.files.map(this.path).sort(compare) ?? [];
    if (!type || file === undefined) return undefined;
    const names = type.typeArguments.map((argument) => this.argumentName(argument));
    if (names.includes(undefined)) return undefined;
    return {
      name: [type.name, ...names.map((argument) => argument!.name)].join(""),
      id: [type.name, ...names.map((argument) => `<${argument!.id}>`)].join(""),
      declared: type.name,
      file,
    };
  }

  private argumentName(type: Type): { name: string; id: string } | undefined {
    const kind = this.compiler.kind(type);
    if (["string", "number", "boolean", "unknown", "any", "null"].includes(kind)) return { name: capitalize(kind), id: kind };
    const element = this.compiler.element(type);
    if (element) {
      const item = this.argumentName(element);
      return item && { name: `${item.name}Array`, id: `${item.id}[]` };
    }
    const name = this.nameOf(type);
    return name && { name: name.name, id: `${name.file}#${name.id}` };
  }

  /** Two types with the same name in one file are possible in functions. */
  private reserve(name: ReturnType<Converter["nameOf"]>, where: string[]): string {
    const file = name?.file ?? this.routeFile;
    const text = name?.name ?? where.flatMap((part) => part.split(/[^\p{L}\p{Nd}_]+/u)).map(capitalize).join("");
    const base = `${file}#${name?.id ?? text}`;
    let key = base;
    for (let number = 2; this.named.has(key); number++) key = `${base}~${number}`;
    this.named.set(key, { name: text, folder: file.split("/").slice(0, -1).join("/"), schema: {} });
    return key;
  }

  /** Where a package is installed depends on the machine, and TypeScript 7 is one package for each platform. */
  private path = (file: string): string => {
    if (platformTypes.test(file)) return "node_modules/typescript/lib.d.ts";
    if (isInPackage(file)) return file.slice(file.lastIndexOf("/node_modules/") + 1);
    return relative(this.root, file).replaceAll("\\", "/");
  };
}

const binary: JsonSchema = { type: "string", format: "binary" };

const platformTypes = /\/node_modules\/(?:typescript\/lib|@typescript\/[^/]+)\//;

const capitalize = (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1);

function enumeration(type: string, values: (string | number | boolean)[]): JsonSchema {
  if (type === "boolean" && values.length === 2) return { type };
  values.sort((a, b) => (type === "number" ? Number(a) - Number(b) : compare(String(a), String(b))));
  return { type, enum: values };
}

/** Sorted, without duplicates, and without what another member already accepts. */
function anyOf(schemas: JsonSchema[]): JsonSchema {
  const members = new Map<string, JsonSchema>();
  for (const schema of schemas.flatMap((schema) => flatten(schema))) members.set(JSON.stringify(schema), schema);
  if (members.has("{}")) return {};
  const nullable = members.delete('{"type":"null"}');
  const list = [...members]
    .filter(([key, { type, format }]) => {
      const all = JSON.stringify({ type });
      return format === "binary" || key === all || !members.has(all);
    })
    .sort(([a], [b]) => compare(a, b))
    .map(([, schema]) => schema);
  if (!nullable) return list.length === 1 ? list[0]! : { anyOf: list };
  const [only] = list;
  if (!only) return { type: "null" };
  if (list.length === 1 && typeof only.type === "string" && !only.enum) return { ...only, type: [only.type, "null"] };
  return { anyOf: [...list, { type: "null" }] };
}

/** Undoes `anyOf`, so that a union in a union is the same as one union. */
function flatten(schema: JsonSchema): JsonSchema[] {
  if (Array.isArray(schema.anyOf) && Object.keys(schema).length === 1) return schema.anyOf as JsonSchema[];
  if (Array.isArray(schema.type)) return schema.type.map((type) => (type === "null" ? { type } : { ...schema, type }));
  return [schema];
}
