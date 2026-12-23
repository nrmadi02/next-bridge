import type { Validators } from "next-go-bridge/client";

// Finds the values of an input and what the generated validators say about them. This never decides whether a
// value is valid: that is the job of the browser and of Go. It says where to change something, which rules
// ran, and to which field an issue belongs.

// The parts of the validators, whose types are not exported.
export type GoCheck = Extract<Validators["operations"][string], { runtime: "go" }>;
export type ValueCheck = Validators["types"][number];
type FieldCheck = NonNullable<GoCheck["path"]>[number];
export type RuleCheck = NonNullable<FieldCheck["rules"]>[number];

export type Input = Record<string, unknown>;

/** A place in an input that can have a value. */
export type Slot = {
  /** Where the value is, so it can be changed. */
  container: Input | unknown[];
  key: string | number;
  value: unknown;
  source: "path" | "query" | "form" | "body";
  type: ValueCheck;
  pointer: boolean;
  quoted: boolean;
  optional: boolean;
  /** Without "dive", which is always the last one. The rules behind it are `inner`. */
  rules: RuleCheck[];
  /** The path in an issue: "body.items.0.name". */
  path: string;
  /** With "*" for every index and map key: "body.items.*.name". */
  pattern: string;
  /** Like `pattern`, but starts at the nearest struct with a name, so it is finite for recursive types. */
  id: string;
  /** Whether the rules run, if all types are right. */
  live: boolean;
  inner: RuleCheck[] | undefined;
};

/** What the validators say about a place. */
export type Place = Omit<Slot, "container" | "key" | "value">;
/** A place in a struct, list, or map. The name in a list is an index. */
export type NamedPlace = Place & { name: string | number };

const sources = ["path", "query", "form"] as const;

/** The fields of the request. */
export function topPlaces(check: GoCheck, types: ValueCheck[]): (Place & { name: string })[] {
  const fields = sources.flatMap((source) => (check[source] ?? []).map((field) => ({ field, source: source as Slot["source"] })));
  if (check.body) fields.push({ field: check.body, source: "body" });
  return fields.map(({ field, source }) => ({
    ...placeOf(field, types, { source, path: field.name, pattern: field.name, id: field.name, live: true }),
    name: field.name,
  }));
}

type Position = Pick<Slot, "source" | "path" | "pattern" | "id" | "live">;

export function placeOf(
  field: Partial<FieldCheck> & { type: ValueCheck },
  types: ValueCheck[],
  position: Position,
): Place {
  let { type, pointer = false } = field;
  while (type.kind === "ref" || type.kind === "nullable") {
    if (type.kind === "nullable") [type, pointer] = [type.type, true];
    else [type, position] = [types[type.type]!, { ...position, id: `#${type.type}` }];
  }
  const rules = field.rules ?? [];
  const dive = rules.find((rule) => rule.rule === "dive");
  return {
    ...position,
    type,
    pointer,
    quoted: field.quoted ?? false,
    optional: field.optional ?? false,
    rules: rules.filter((rule) => rule.rule !== "dive"),
    inner: dive?.rules,
  };
}

/** The places directly inside a value. Of a list or map, only one, for the given key. */
export function childPlaces(
  place: Place,
  types: ValueCheck[],
  key: string | number = "*",
): NamedPlace[] {
  const { type, source, path, pattern, id } = place;
  const live = place.live && !place.rules.some((rule) => rule.rule === "stop");
  if (type.kind === "array" || type.kind === "map") {
    const position = { source, path: `${path}.${wellFormed(String(key))}`, pattern: `${pattern}.*`, id: `${id}.*`, live: live && !!place.inner };
    const items = type.kind === "array" ? type.items : type.values;
    return [{ ...placeOf({ type: items, rules: place.inner ?? [] }, types, position), name: key }];
  }
  if (type.kind !== "struct") return [];
  return type.fields.map((field) => {
    const inside = (parent: string) => `${parent}.${field.name}`;
    return { ...placeOf(field, types, { source, path: inside(path), pattern: inside(pattern), id: inside(id), live }), name: field.name };
  });
}

/** All places in an input, also the ones of missing fields. */
export function slotsOf(check: GoCheck, { types }: Validators, input: Input): Slot[] {
  const slots: Slot[] = [];
  const visit = ({ name: _, ...place }: NamedPlace, container: Slot["container"], key: string | number) => {
    const value = Object.hasOwn(container, key) ? (container as Input)[String(key)] : undefined;
    slots.push({ ...place, container, key, value });
    if (typeof value !== "object" || value === null || value instanceof Date || isRaw(value)) return;
    if (Array.isArray(value) !== (place.type.kind === "array")) return;
    if (place.type.kind === "struct") {
      for (const child of childPlaces(place, types)) visit(child, value as Input, child.name);
    } else {
      for (const key of Object.keys(value)) for (const child of childPlaces(place, types, key)) visit(child, value as Input, key);
    }
  };
  for (const { name, ...place } of topPlaces(check, types)) {
    if (place.source === "body" || place.source === "path") {
      visit({ name, ...place }, input, name);
      continue;
    }
    // In a query or form, everything is a list of values, and a field that is not a list has the first one.
    const value = Object.hasOwn(input, name) ? input[name] : undefined;
    const values = (Array.isArray(value) ? value : [value]).map((value: unknown, index) => ({ value, index }));
    const sent = values.filter(({ value }) => value !== undefined && !isNoFile(value));
    const isList = place.type.kind === "array";
    slots.push({ ...place, container: input, key: name, value: isList ? value : sent[0]?.value });
    if (!isList) continue;
    sent.forEach(({ value: item, index }, i) => {
      const [container, key] = Array.isArray(value) ? [value, index] : [input, name];
      for (const { name: _, ...child } of childPlaces(place, types, i)) slots.push({ ...child, container, key, value: item });
    });
  }
  return slots;
}

/** What a browser sends for a file input without a file. The servers ignore it. */
const isNoFile = (value: unknown) => value instanceof File && /^$|\/$/.test(value.name) && value.size === 0;

type UsedRule = { id: string; pattern: string; type: ValueCheck; rule: RuleCheck };

/** Every rule that can run, as `keyOf`, with the pattern of one place where it does. */
export function rulesOf(check: GoCheck, { types }: Validators): Map<string, UsedRule> {
  const found = new Map<string, UsedRule>();
  const structs = new Set<ValueCheck>();
  const visit = (place: NamedPlace) => {
    if (!place.live) return;
    for (const rule of place.rules) {
      if (rule.rule === "stop") return;
      if (rule.rule !== "omitempty") found.set(keyOf(place, rule), { id: place.id, pattern: place.pattern, type: place.type, rule });
    }
    if (place.type.kind === "struct") {
      if (structs.has(place.type)) return;
      structs.add(place.type);
    }
    childPlaces(place, types).forEach(visit);
  };
  topPlaces(check, types).forEach(visit);
  return found;
}

export const keyOf = ({ id }: Pick<Slot, "id">, rule: RuleCheck) => `${id} ${nameOf(rule)}`;

export function nameOf(rule: RuleCheck): string {
  if (rule.rule === "anyOf") return rule.rules.map(nameOf).join("|");
  if (rule.rule === "oneof") return `oneof=${rule.values.join(" ")}`;
  return "param" in rule ? `${rule.rule}=${rule.param}` : rule.rule;
}

/** Whether Go means this rule in an issue. It writes the parameters as they are in the tag. */
export function isAbout(rule: RuleCheck, message: string): boolean {
  const text = message.replace(/^must satisfy the rule /, "");
  if (text === message) return false;
  const starts = (part: string, { rule }: RuleCheck) => part === rule || part.startsWith(`${rule}=`);
  if (rule.rule !== "anyOf") return starts(text, rule);
  const parts = text.split("|");
  return parts.length === rule.rules.length && rule.rules.every((alternative, i) => starts(parts[i]!, alternative));
}

/** Go replaces lone surrogates. */
export const wellFormed = (text: string) => text.replace(/\p{Surrogate}/gu, "\ufffd");

/** A number in JSON with the given notation, which a number in JavaScript would lose. */
export const raw = (json: string): unknown => (JSON as unknown as { rawJSON(text: string): unknown }).rawJSON(json);
export const isRaw = (value: unknown): value is { rawJSON: string } =>
  (JSON as unknown as { isRawJSON(value: unknown): boolean }).isRawJSON(value);
