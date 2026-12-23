import type { Validators } from "next-go-bridge/client";
import type { Random } from "./random";
import { childPlaces, type GoCheck, type Input, keyOf, type Place, raw, type RuleCheck, rulesOf, type Slot, slotsOf, topPlaces, type ValueCheck, wellFormed } from "./slots";

// Generates inputs: a valid one, in which most of the time a few places are changed. It reads the generated
// validators, but only to find good values. What it believes to be valid does not have to be.

export const UUID = "123e4567-e89b-12d3-a456-426614174000";

/** Notations of numbers. As JSON, only some of them are possible. */
const NUMBERS = `0 -0 1 -1 2 3 4 5 6 7 9 10 22 30 100 200 300 1000 1.0 2.0 1e0 1e3 1E2 20e-1 300e-2 0.5 1.5 -1.5 0.1 0.3 -0.1
  0.30000000000000004 2.4999999999999999999 1e-7 -1e-7 1e-400 5e-324 1e21 1e20 -1e21 1e400 -1e400 3.4028235e38 3.4028236e38 1.7976931348623157e308
  127 128 -128 -129 255 256 32767 32768 65535 65536 2147483647 2147483648 -2147483648 -2147483649 4294967295 4294967296
  9007199254740991 9007199254740992 9007199254740993 9007199254740992.0 9007199254740993.0 9007199254740994.0 -9007199254740993
  9.007199254740992e15 9223372036854775807 9223372036854775808 -9223372036854775808 -9223372036854775809 9223372036854775807.0
  18446744073709551615 18446744073709551616 18446744073709551615.0 1000000000000000000000`.split(/\s+/);

const NOT_JSON_NUMBERS = ["007", "00", "-00", "+1", " 1", "1 ", "\n1", "0x1", "0b1", "1_000", "1,0", "1.", ".5", "1e", "e1", "--1", "NaN", "Infinity", "-Infinity", "nan", "inf", "١"];

export const TEXTS = [
  ...["", "a", "ab", "abc", "abcd", "abcde", "é", "e\u0301", "ß", " ", " a", "\u0000", "\ufeff", "\ufeffa", "\ufffd", "\u2028"],
  ...["😀", "😀😀", "😀😀😀", "a😀b", "👨‍👩‍👧", "\ud800", "\udc00", "\udc00\ud800", "a\ud83d", "\ud83d😀", "\ud800\ud800\ud800"],
  ...["\n", "\r", "\r\n", "\n\r", "a\n", "\n\n", "a\r\nb", "\t", "a&b=c", "a+b", "a%20b", "%", "%zz", "a/b", '"', "\\", "a\\", '"a"', '"abc"', '"\ud800"', '""', '"a', " \"a\""],
  ...[UUID, UUID.toUpperCase(), `${UUID}\n`, ` ${UUID}`, `{${UUID}}`, UUID.replaceAll("-", ""), UUID.replace("4", "g"), UUID.slice(1)],
  ...["a@b.co", "é@b.co", "a@b", "@", "ab.co", "a@@b.co", "A <a@b.co>", "a@b.co\n", "a b@c.de"],
  ...["true", "false", "True", "TRUE", "t", "null", "undefined", "[]", "{}", "__proto__"],
  ...["2024-02-29T12:00:00Z", "2023-02-29T12:00:00Z", "0001-01-01T00:00:00Z", "9999-01-01T00:00:00Z", "low", "YQ==", "YQ"],
  ...NUMBERS,
  ...NOT_JSON_NUMBERS,
  "x".repeat(3000),
];

const JSON_NUMBERS: unknown[] = [...NUMBERS.map(raw), 0, -0, 1, 2.5, 2 ** 31, 2 ** 53, 2 ** 53 + 2, 2 ** 63, 2 ** 64, 1e21, -(2 ** 63), 0.1 + 0.2];

const jsonValues = (): unknown[] => [
  ...[null, undefined, true, false, NaN, Infinity, new Date(0), new Date(NaN), [], {}, [null], [[]], ["a"], [1], { a: 1 }, { a: null }],
  ...["", "a", "0", "1", "true", 0, 1, 3, raw("1.0"), Array(3), [undefined], own("__proto__", null), own("__proto__", { min: 1 })],
];

/** Not here: a key with "][", because Go splits it in the path of an issue. LIMITATIONS says so. */
const KEYS = ["a", "b", "k", "abcd", "", " ", "0", "a.b", "a[0]", "[", "]", '"', "é😀", "\ud800", "\udfff", "__proto__", "constructor", "toString", "length", "name", "a\nb"];

const FILES = () => [
  new File(["x"], "a.txt", { type: "text/plain" }),
  new File(["text"], ""),
  new File([], ""), // an input for files without a file
  new File([], "", { type: "text/plain" }),
  new File([], "empty.txt"),
  new File([], "folder/"),
  new File(["x"], "folder/a.txt"),
  new File(["x"], 'q"uo;te\\\n.txt'),
  new Blob(["x"]),
  new Blob([]),
];

/** An object with one property, also if it is `__proto__`. */
const own = (key: string, value: unknown): Input => put({}, key, value);

function put(object: Input, key: string, value: unknown): Input {
  Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true });
  return object;
}

function set({ container, key }: Slot, value: unknown): void {
  if (Array.isArray(container)) container[Number(key)] = value;
  else put(container, String(key), value);
}

/** Values by the pattern of their place. */
export type Samples = Record<string, readonly unknown[]>;

export class Generator {
  /** The rules of an endpoint take turns, so none of them depends on luck. */
  private readonly turns = new Map<string, number>();
  private readonly rules: { id: string; rule: RuleCheck }[];

  constructor(
    private readonly check: GoCheck,
    private readonly validators: Validators,
    /** Valid values for the places that the generated validators say too little about. */
    private readonly samples: Samples,
    /** Wrong values that random changes would rarely find. */
    private readonly broken: Samples,
  ) {
    this.rules = [...rulesOf(check, validators).values()];
  }

  input(random: Random): { input: Input; changes: string[] } {
    const input: Input = {};
    for (const place of topPlaces(this.check, this.validators.types)) {
      const value = this.valid(random, place);
      if (value !== undefined || random.chance(0.2)) put(input, place.name, value);
    }
    const changes: string[] = [];
    if (random.chance(0.75)) {
      for (let left = random.pick([1, 1, 1, 2, 3]); left > 0; left--) this.change(random, input, changes);
    }
    return { input, changes };
  }

  private valid(random: Random, place: Place): unknown {
    const { type, pointer, optional, source, pattern } = place;
    const isJSON = source === "body";
    // The rules also run on the zero value of a missing field, unless "omitempty" is in front of them.
    const omits = pointer || place.rules[0]?.rule === "omitempty";
    if (optional && (omits || fits(place, type.kind === "string" ? "" : 0)) && random.chance(0.25)) return undefined;
    if (pointer && isJSON && random.chance(0.2)) return null;
    const samples = this.samples[pattern];
    if (samples) return copy(random.pick(samples));
    switch (type.kind) {
      case "string":
      case "integer":
      case "float": {
        // Several times, because some of the candidates are random.
        for (let attempt = 0; attempt < 50; attempt++) {
          const fitting = this.candidates(random, place).filter((value) => fits(place, textOf(value)));
          if (fitting.length > 0) return random.pick(fitting);
        }
        throw new Error(`There is no valid value for ${pattern}`);
      }
      case "boolean":
        return place.quoted ? random.pick(["true", "false"]) : random.chance(0.5);
      case "upload":
        return random.pick([FILES()[0], FILES()[1], FILES()[4], FILES()[8]]);
      case "array": {
        const lengths = type.length === undefined ? this.lengths(random, place) : [type.length];
        return Array.from({ length: random.pick(lengths) }, () => this.element(random, place));
      }
      case "map": {
        const map: Input = {};
        const length = random.pick(this.lengths(random, place));
        for (let left = 50; left > 0 && new Set(Object.keys(map).map(wellFormed)).size < length; left--) {
          put(map, random.pick(KEYS), this.element(random, place));
        }
        return map;
      }
      case "struct": {
        const struct: Input = {};
        for (const child of childPlaces(place, this.validators.types)) {
          const value = this.valid(random, child);
          if (value !== undefined) put(struct, String(child.name), value);
        }
        return struct;
      }
      default:
        throw new Error(`${pattern} needs samples`);
    }
  }

  private element(random: Random, place: Place): unknown {
    const value = this.valid(random, childPlaces(place, this.validators.types)[0]!);
    return value === undefined ? null : value;
  }

  private lengths(random: Random, place: Place): number[] {
    // Recursive types have to end somewhere.
    const depth = place.path.split(".").length;
    if (place.source === "path") return [1, 2, 3].filter((length) => fits(place, length));
    const lengths = depth > 5 ? [0] : random.chance(0.5) ? [0, 1, 2] : [0, 1, 2, 3, 4, 5];
    const fitting = lengths.filter((length) => fits(place, length));
    return fitting.length > 0 ? fitting : [0, 1, 2, 3, 4, 5].filter((length) => fits(place, length));
  }

  /** Values of the right type, most of them near a limit. */
  private candidates(random: Random, place: Place): unknown[] {
    const values = this.anyCandidates(random, place);
    return place.source === "path" ? values.filter((value) => isSegment(textOf(value))) : values;
  }

  private anyCandidates(random: Random, { type, rules, quoted, source }: Place): unknown[] {
    const flat = rules.flatMap((rule) => (rule.rule === "anyOf" ? rule.rules : [rule]));
    const limits = flat.flatMap((rule) => ("param" in rule ? [rule.param] : []));
    const values = flat.flatMap((rule) => (rule.rule === "oneof" ? rule.values : []));
    if (type.kind === "string") {
      const chars = random.pick([["a"], ["é"], ["😀"], ["\ud800"], ["a", "😀", "\n"], ["a", "é", "\ud800"]]);
      const text = (length: number) => Array.from({ length }, () => random.pick(chars)).join("");
      const near = limits.flatMap((limit) => [limit - 1, limit, limit + 1]).filter((length) => length >= 0);
      const emails = flat.some((rule) => rule.rule === "email") ? ["a@b.co", "me@mail.example", "é@b.co"] : [];
      const uuids = flat.some((rule) => rule.rule === "uuid") ? [UUID, UUID.replaceAll("e", "0")] : [];
      return [...near.map(text), ...values, ...emails, ...uuids, ...(limits.length > 0 ? [] : ["", "abc", "\n", "é"])];
    }
    const steps = type.kind === "float" ? [-1, -0.25, 0, 0.25, 1] : [-1, 0, 1];
    const numbers = [...limits.flatMap((limit) => steps.map((step) => String(limit + step))), ...values, "0", "1", "3"];
    if (type.kind === "integer") numbers.push(...rangeOf(type.format).map(String), "3.0", "3e0");
    const literals = numbers.filter(isNumber);
    if (source !== "body" || quoted) return literals;
    return literals.map((text) => (String(Number(text)) === text && random.chance(0.7) ? Number(text) : raw(text)));
  }

  /** Changes one place. `changes` describes it. */
  private change(random: Random, input: Input, changes: string[]): void {
    const all = slotsOf(this.check, this.validators, input);
    if (random.chance(0.05)) {
      put(input, random.pick(["unknown", "__proto__", "constructor"]), random.pick(["a", 1, ["a", "b"]]));
      changes.push("unknown field");
      return;
    }
    if (random.chance(0.15)) {
      const slot = random.pick([...all.filter(({ pattern }) => this.broken[pattern]), undefined]);
      if (slot) {
        set(slot, copy(random.pick(this.broken[slot.pattern]!)));
        changes.push(slot.path);
        return;
      }
    }
    if (random.chance(0.5) && this.breakRule(random, all, changes)) return;
    const ruled = all.filter((slot) => slot.live && slot.rules.length > 0);
    const from = ruled.length > 0 && random.chance(0.7) ? ruled : all;
    // The least used place, so that all of them get their turn.
    const least = Math.min(...from.map(({ id }) => this.turns.get(id) ?? 0));
    const slot = random.pick(from.filter(({ id }) => (this.turns.get(id) ?? 0) === least));
    this.turns.set(slot.id, least + 1);
    const { container, key, path } = slot;

    const value = this.changed(random, slot);
    if (value === removed) {
      if (Array.isArray(container)) container.splice(Number(key), 1);
      else delete container[key];
      changes.push(`${path} removed`);
    } else {
      set(slot, value);
      changes.push(path);
    }
  }

  /** Breaks the least used rule for which the input has a value of the right type, and no rule in front of it. */
  private breakRule(random: Random, slots: Slot[], changes: string[]): boolean {
    const turn = ({ id, rule }: { id: string; rule: RuleCheck }) => this.turns.get(keyOf({ id }, rule)) ?? 0;
    for (const aim of [...this.rules].sort((a, b) => turn(a) - turn(b)).slice(0, 20)) {
      const slot = slots.find(({ id, live }) => live && id === aim.id);
      if (!slot) continue;
      const { type, rules } = slot;
      const index = rules.findIndex((rule) => keyOf(slot, rule) === keyOf(aim, aim.rule));
      const breaks = (value: string | number) =>
        fits({ type, rules: rules.slice(0, index) }, value) && !fits({ type, rules: [aim.rule] }, value) && fits({ type, rules: [] }, value);
      let values: unknown[];
      if (type.kind === "array" || type.kind === "map") {
        const lengths = [0, 1, 2, 3, 4, 5, 6].filter((length) => breaks(length) && (length > 0 || slot.source !== "path"));
        if (lengths.length === 0) continue;
        const length = random.pick(lengths);
        const items = Array.from({ length }, () => this.element(random, slot));
        values = [type.kind === "array" ? items : Object.fromEntries(items.map((item, i) => [`key${i}`, item]))];
      } else {
        const omits = rules.slice(0, index).some((rule) => rule.rule === "omitempty") && !slot.pointer;
        values = [...this.candidates(random, slot), ...(type.kind === "string" ? ["x", "xyz"] : [])].filter((value) => {
          const text = textOf(value);
          return breaks(text) && !(omits && (text === "" || Number(text) === 0));
        });
      }
      if (values.length === 0) continue;
      set(slot, random.pick(values));
      changes.push(slot.path);
      this.turns.set(keyOf(aim, aim.rule), turn(aim) + 1);
      return true;
    }
    return false;
  }

  private changed(random: Random, slot: Slot): unknown {
    const { type, source, value } = slot;
    if (source === "path") {
      const texts = [...TEXTS, ...this.candidates(random, { ...slot, type: { kind: "string" } })].map(String).filter(isSegment);
      if (type.kind !== "array") return random.pick(type.kind === "string" ? texts : [...texts, ...NUMBERS]);
      return Array.from({ length: random.pick([1, 2, 3, 4, 5]) }, () => random.pick(random.chance(0.5) ? texts : ["ab", "a/b", "a b"]));
    }
    if (random.chance(0.12)) return removed;
    if (type.kind === "array" || type.kind === "map") {
      if (type.kind === "array" && random.chance(0.2)) {
        // The same element several times, which may be wrong in itself.
        const element = this.changed(random, { ...slot, ...childPlaces(slot, this.validators.types)[0]!, container: [], value: undefined });
        return Array(random.pick([2, 3])).fill(element === removed ? this.element(random, slot) : element);
      }
      if (Array.isArray(value) && random.chance(0.75)) {
        const length = random.pick([0, 0, 1, 1, 2, 3, 4, 5, 6, 40]);
        return Array.from({ length }, (_, i) => (i < value.length ? value[i] : length > 6 && i > 0 ? value[0] ?? this.element(random, slot) : this.element(random, slot)));
      }
      if (type.kind === "map" && random.chance(0.75)) {
        const map: Input = {};
        for (let left = random.pick([0, 0, 1, 2, 3, 4, 5]); left > 0; left--) put(map, random.pick(KEYS), this.element(random, slot));
        return map;
      }
    }
    if (type.kind === "struct" && typeof value === "object" && value !== null && random.chance(0.4)) {
      return put({ ...value }, random.pick(["unknown", "__proto__", "Name", "TEXT"]), random.pick(jsonValues()));
    }
    if (source === "body") {
      if (type.kind === "struct" && random.chance(0.3)) return {};
      const near = isScalar(type) ? this.candidates(random, slot) : [];
      if (near.length > 0 && random.chance(0.5)) return random.pick(near);
      const own = slot.quoted || type.kind === "string" || type.kind === "text" ? TEXTS : type.kind === "integer" || type.kind === "float" ? JSON_NUMBERS : jsonValues();
      return random.pick(random.chance(0.7) ? own : random.pick([TEXTS, JSON_NUMBERS, jsonValues()]));
    }
    return this.changedText(random, slot);
  }

  /** For a query or form, which only take texts, numbers, booleans, dates, and lists of them. */
  private changedText(random: Random, slot: Slot): unknown {
    const isUpload = slot.type.kind === "upload" || (slot.type.kind === "array" && slot.type.items.kind === "upload");
    const one = () => {
      if (slot.source === "form" && random.chance(isUpload ? 0.8 : 0.08)) return random.pick(FILES());
      const near = isScalar(slot.type) ? this.candidates(random, slot) : [];
      if (near.length > 0 && random.chance(0.4)) return random.pick(near);
      if (random.chance(0.15)) return random.pick([0, -0, 1, 2.5, 1e21, 2 ** 53, true, false, 2n ** 63n, 2n ** 64n - 1n, new Date(0)]);
      return random.pick(TEXTS);
    };
    // Also for a field that is not a list: it has the first value. But there are no lists of lists.
    return !Array.isArray(slot.container) && random.chance(0.15) ? Array.from({ length: random.below(4) }, one) : one();
  }
}

/** So that a change never reaches the next input. */
function copy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copy);
  if (typeof value !== "object" || value === null || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]));
}

const removed = Symbol("removed");
const isScalar = (type: ValueCheck) => ["string", "integer", "float"].includes(type.kind);
const isNumber = (text: string) => /^-?(0|[1-9]\d*)(\.\d+)?(e[+-]?\d+)?$/i.test(text);

/** The client throws a `TypeError` for the first ones, and `encodeURIComponent` throws for lone surrogates. */
const isSegment = (text: string) => !["", ".", ".."].includes(text) && wellFormed(text) === text;

/** The limits of an integer type and the numbers next to them. */
function rangeOf(format: string): bigint[] {
  const bits = BigInt(/\d+/.exec(format)?.[0] ?? 64);
  const [min, max] = format.startsWith("u") ? [0n, 2n ** bits - 1n] : [-(2n ** (bits - 1n)), 2n ** (bits - 1n) - 1n];
  return [min - 1n, min, min + 1n, max - 1n, max, max + 1n];
}

const textOf = (value: unknown): string =>
  typeof value === "object" && value !== null && "rawJSON" in value ? String(value.rawJSON) : String(value);

/** Whether a text, a number as a text, or a length is probably valid. */
function fits({ type, rules }: Pick<Place, "type" | "rules">, value: string | number): boolean {
  if (type.kind === "integer") {
    const [, min, , , max] = rangeOf(type.format);
    if (!Number.isSafeInteger(Number(value)) && !/^-?\d+$/.test(String(value))) return false;
    const integer = BigInt(/^-?\d+$/.test(String(value)) ? value : Number(value));
    if (integer < min! || integer > max!) return false;
  }
  const isText = type.kind === "string";
  const size = isText ? [...String(value)].length : Number(value);
  const holds = (rule: RuleCheck): boolean => {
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
        return size === rule.param;
      case "oneof":
        return rule.values.includes(String(value));
      case "uuid":
        return value === UUID || value === UUID.replaceAll("e", "0");
      case "email":
        return /^[\wé]+@\w+\.\w+$/.test(String(value));
      case "anyOf":
        return rule.rules.some(holds);
    }
    return true;
  };
  return rules.every(holds);
}
