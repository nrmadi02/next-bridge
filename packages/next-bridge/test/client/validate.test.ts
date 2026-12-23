import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkGo, wireForm, type Wire } from "../../src/client/validate";
import type { FieldCheck, GoCheck, IntegerFormat, RuleCheck, Validators, ValueCheck } from "../../src/codegen/ir";

type Input = { params?: Wire["params"]; query?: string; form?: FormData; body?: unknown };

const string: ValueCheck = { kind: "string" };
const float: ValueCheck = { kind: "float", format: "float64" };
const integer = (format: IntegerFormat = "int"): ValueCheck => ({ kind: "integer", format });
const list = (items: ValueCheck, length?: number): ValueCheck => ({ kind: "array", items, ...(length !== undefined && { length }) });
const struct = (...fields: FieldCheck[]): ValueCheck => ({ kind: "struct", fields });
const size = (rule: "min" | "max" | "len" | "gt" | "gte" | "lt" | "lte", param: number): RuleCheck => ({ rule, param });
const omitempty: RuleCheck = { rule: "omitempty" };
const dive = (...rules: RuleCheck[]): RuleCheck => ({ rule: "dive", rules });

/** Issues as "path: message". */
function run(check: Omit<GoCheck, "runtime">, input: Input, types: ValueCheck[] = []): string[] {
  const wire: Wire = {
    params: input.params ?? {},
    query: new URLSearchParams(input.query),
    form: wireForm(input.form ?? new FormData()),
    body: JSON.stringify(input.body),
  };
  return checkGo({ runtime: "go", ...check }, types, wire).map((issue) => `${issue.path}: ${issue.message}`);
}

/** Checks one value as the property "a" of the body. Without a value, the property is missing. */
function field(type: ValueCheck, options: Partial<FieldCheck>, ...value: unknown[]): string[] {
  const body = value.length > 0 ? { a: value[0] } : {};
  return run({ body: { name: "body", type: struct({ name: "a", type, ...options }) } }, { body });
}

/** Checks a text as the query parameter "a". */
const text = (type: ValueCheck, value: string): string[] =>
  run({ query: [{ name: "a", type }] }, { query: new URLSearchParams({ a: value }).toString() });

function fixture(name: string): (input: Input) => string[] {
  const path = new URL(`../fixtures/ir/validators/${name}.json`, import.meta.url);
  const { types, operations } = (JSON.parse(readFileSync(path, "utf8")) as { validators: Validators }).validators;
  return (input) => run(Object.values(operations)[0] as GoCheck, input, types);
}

function formOf(...entries: [string, string | File][]): FormData {
  const form = new FormData();
  for (const [name, value] of entries) form.append(name, value);
  return form;
}

describe("wireForm", () => {
  it("has the texts that a real encoder sends", async () => {
    const form = formOf(["a\nb", "x\ny\rz\r\nw\n\r"], ["plain", "text"]);
    const wire = wireForm(form);
    expect(wire).toEqual([["a\r\nb", "x\r\ny\r\nz\r\nw\r\n\r\n"], ["plain", "text"]]);
    const response = new Response(form);
    expect(await response.clone().text()).toContain('name="a%0D%0Ab"\r\n\r\nx\r\ny\r\nz\r\nw\r\n\r\n\r\n');
    expect([...(await response.formData())]).toEqual(wire);
  });

  it("drops only files without a name and content", () => {
    const wire = wireForm(
      formOf(["a", new File([], "")], ["b", new File([], "b.txt")], ["c", new File(["x"], "")], ["d", new File([], "dir/")]),
    );
    expect(wire.map(([name]) => name)).toEqual(["b", "c"]);
  });

  it("gives files the type and name that arrive", async () => {
    const typed = new File(["x"], "x.png", { type: "image/png" });
    const wire = wireForm(formOf(["a", typed], ["b", new File(["abc"], "dir/x\ny")]));
    const [a, b] = wire.map(([, value]) => value as File);
    expect(a).toBe(typed);
    expect([b!.type, b!.name, b!.size, await b!.text()]).toEqual(["application/octet-stream", "x\ny", 3, "abc"]);
    const sent = (await new Response(formOf(["b", new File(["abc"], "x")])).formData()).get("b") as File;
    expect(sent.type).toBe("application/octet-stream");
  });
});

describe("numbers", () => {
  it.each(["0", "-0", "1.0", "1e3", "10E-1", "1e-400", "9007199254740993"])("accepts the text %s as an integer", (value) => {
    expect(text(integer("int64"), value)).toEqual([]);
  });

  it.each(["", "+1", "0x1", "007", " 1", "1 ", "1_000", "NaN", "1.", ".5", "1.5", "-", "1e", "1n", "1\n"])(
    "rejects the text %j as an integer",
    (value) => expect(text(integer(), value)).toEqual(["a: expected an integer"]),
  );

  it.each<[IntegerFormat, string, string]>([
    ["int8", "-128", "127"],
    ["int16", "-32768", "32767"],
    ["int32", "-2147483648", "2147483647"],
    ["int64", "-9223372036854775808", "9223372036854775807"],
    ["int", "-9223372036854775808", "9223372036854775807"],
    ["uint8", "0", "255"],
    ["uint16", "0", "65535"],
    ["uint32", "0", "4294967295"],
    ["uint64", "0", "18446744073709551615"],
    ["uint", "0", "18446744073709551615"],
  ])("knows the limits of %s", (format, min, max) => {
    expect([...text(integer(format), min), ...text(integer(format), max)]).toEqual([]);
    const problem = [`a: is out of range for ${format}`];
    expect(text(integer(format), String(BigInt(min) - 1n))).toEqual(problem);
    expect(text(integer(format), String(BigInt(max) + 1n))).toEqual(problem);
  });

  it("limits other notations of integers to 2^53", () => {
    expect(text(integer("int64"), "9007199254740992.0")).toEqual([]);
    expect(text(integer("int64"), "9007199254740994.0")).toEqual(["a: is out of range for int64"]);
    expect(text(integer("int64"), "1e400")).toEqual(["a: is out of range for int64"]);
    expect(text(integer("uint8"), "-1.0")).toEqual(["a: is out of range for uint8"]);
  });

  it("reads JSON numbers as they are written", () => {
    expect(field(integer("int64"), {}, 1e20)).toEqual(["body.a: is out of range for int64"]);
    expect(field(integer("uint64"), {}, 1e21)).toEqual(["body.a: is out of range for uint64"]);
    expect(field(integer(), {}, 1.5)).toEqual(["body.a: expected an integer"]);
    expect(field(integer("uint8"), {}, -0)).toEqual([]);
    expect(field(integer(), {}, "1")).toEqual(["body.a: expected a number, got a string"]);
    expect(field(integer(), {}, NaN)).toEqual(["body.a: must not be null"]);
  });

  it("does not round integers from JSON.rawJSON", () => {
    const { rawJSON } = JSON as unknown as { rawJSON(text: string): unknown };
    expect(field(integer("int64"), { rules: [size("lte", 2 ** 63)] }, rawJSON("9223372036854775807"))).toEqual([]);
    expect(field(integer("int64"), {}, rawJSON("9223372036854775808"))).toEqual(["body.a: is out of range for int64"]);
  });

  it("only rejects floats that certainly overflow", () => {
    const float32: ValueCheck = { kind: "float", format: "float32" };
    expect(text(float32, "3.4028235677973366e38")).toEqual([]);
    expect(text(float32, "-3.40282356779734e38")).toEqual(["a: is out of range for float32"]);
    expect(text(float, "1.7976931348623157e308")).toEqual([]);
    expect(text(float, "1e309")).toEqual(["a: is out of range for float64"]);
    expect(text(float, "0x1")).toEqual(["a: expected a number"]);
  });

  it("compares integers and floats exactly", () => {
    expect(text(integer("int64"), "9007199254740993")).toEqual([]);
    const query = [{ name: "a", type: integer("int64"), rules: [size("gt", 2 ** 53)] }];
    expect(run({ query }, { query: "a=9007199254740993" })).toEqual([]);
    expect(run({ query }, { query: "a=9007199254740992" })).toEqual(["a: must satisfy the rule gt=9007199254740992"]);
    expect(field(float, { rules: [size("len", 0.5)] }, 0.5)).toEqual([]);
    expect(field(integer(), { rules: [size("len", 5)] }, 5)).toEqual([]);
  });
});

describe("path, query, and form", () => {
  it("only accepts true and false as a boolean", () => {
    expect([...text({ kind: "boolean" }, "true"), ...text({ kind: "boolean" }, "false")]).toEqual([]);
    for (const value of ["1", "True", ""]) expect(text({ kind: "boolean" }, value)).toEqual(["a: expected true or false"]);
  });

  it("uses the first value of a repeated key", () => {
    const query = [{ name: "a", type: integer() }];
    expect(run({ query }, { query: "a=1&a=x" })).toEqual([]);
    expect(run({ query }, { query: "a=x&a=1" })).toEqual(["a: expected an integer"]);
  });

  it("treats a missing list as empty if it is required, and as nil otherwise", () => {
    const query: FieldCheck[] = [
      { name: "a", type: list(string), rules: [omitempty, size("min", 1)] },
      { name: "b", type: list(string), optional: true, rules: [omitempty, size("min", 1)] },
      { name: "c", type: list(string), optional: true, rules: [size("min", 1)] },
    ];
    expect(run({ query }, {})).toEqual(["a: must satisfy the rule min=1", "c: must satisfy the rule min=1"]);
  });

  it("treats a missing catch-all as empty, even if it is optional", () => {
    const path: FieldCheck[] = [{ name: "a", type: list(string), optional: true, rules: [omitempty, size("min", 1)] }];
    expect(run({ path }, {})).toEqual(["a: must satisfy the rule min=1"]);
    expect(run({ path }, { params: { a: ["x"] } })).toEqual([]);
  });

  it("names the elements of a list", () => {
    const query = [{ name: "a", type: list(integer(), undefined), rules: [dive(size("max", 5))] }];
    expect(run({ query }, { query: "a=1&a=x&a=9" })).toEqual(["a.1: expected an integer"]);
    expect(run({ query }, { query: "a=1&a=9" })).toEqual(["a.1: must satisfy the rule max=5"]);
  });

  it("reports in the order path, query, form", () => {
    const one = (name: string): FieldCheck[] => [{ name, type: string }];
    expect(run({ form: one("c"), query: one("b"), path: one("a") }, {})).toEqual([
      "a: is required",
      "b: is required",
      "c: is required",
    ]);
  });

  it("counts a new line of a form as two characters", () => {
    const form = [{ name: "a", type: string, rules: [size("max", 3)] }];
    expect(run({ form }, { form: formOf(["a", "x\ny"]) })).toEqual(["a: must satisfy the rule max=3"]);
    expect(run({ form }, { form: formOf(["a", "x\n"]) })).toEqual([]);
    const min = [{ name: "a", type: string, rules: [size("min", 4)] }];
    expect(run({ form: min }, { form: formOf(["a", "x\ny"]) })).toEqual([]);
  });

  it("tells files from texts", () => {
    const form: FieldCheck[] = [
      { name: "file", type: { kind: "upload" } },
      { name: "files", type: list({ kind: "upload" }), optional: true },
      { name: "text", type: string },
    ];
    const file = new File(["x"], "x");
    expect(run({ form }, { form: formOf(["file", file], ["files", file], ["text", "x"]) })).toEqual([]);
    expect(run({ form }, { form: formOf(["file", "x"], ["files", file], ["files", "x"], ["text", file]) })).toEqual([
      "file: expected a file",
      "files.1: expected a file",
      "text: expected a text, not a file",
    ]);
    expect(run({ form }, { form: formOf(["file", new File([], "")], ["text", ""]) })).toEqual(["file: is required"]);
  });
});

describe("JSON", () => {
  it("accepts null only where Go does", () => {
    for (const type of [string, integer(), float, list(string), struct(), { kind: "text" }, { kind: "map", values: string }] as ValueCheck[]) {
      expect(field(type, {}, null)).toEqual(["body.a: must not be null"]);
      expect(field(type, { optional: true }, null)).toEqual(["body.a: must not be null"]);
      expect(field(type, { optional: true, pointer: true }, null)).toEqual([]);
      expect(field(list({ kind: "nullable", type }), {}, [null])).toEqual([]);
    }
    expect(field({ kind: "unknown" }, {}, null)).toEqual([]);
    expect(field({ kind: "unknown" }, {})).toEqual(["body.a: is required"]);
  });

  it("describes a wrong type", () => {
    expect(field(string, {}, 1)).toEqual(["body.a: expected a string, got a number"]);
    expect(field({ kind: "boolean" }, {}, "true")).toEqual(["body.a: expected a boolean, got a string"]);
    expect(field(struct(), {}, [])).toEqual(["body.a: expected an object, got an array"]);
    expect(field({ kind: "map", values: string }, {}, 1)).toEqual(["body.a: expected an object, got a number"]);
    expect(field(list(string), {}, {})).toEqual(["body.a: expected an array, got an object"]);
    expect(field({ kind: "text" }, {}, true)).toEqual(["body.a: expected a string, got a boolean"]);
  });

  it("reports the count and the items of a fixed array", () => {
    expect(field(list(integer(), 2), {}, [1, 2])).toEqual([]);
    expect(field(list(integer(), 2), {}, ["x"])).toEqual([
      "body.a: expected 2 items, got 1",
      "body.a.0: expected a number, got a string",
    ]);
    expect(field(list(integer(), 1), {}, [1, "x"])).toEqual(["body.a: expected 1 items, got 2"]);
  });

  it("reads quoted values", () => {
    const quoted = { quoted: true } as const;
    expect(field(integer(), quoted, "5")).toEqual([]);
    expect(field(integer(), quoted, 5)).toEqual(["body.a: expected a string, got a number"]);
    expect(field(integer(), quoted, "05")).toEqual(["body.a: expected an integer"]);
    expect(field({ kind: "boolean" }, quoted, "true")).toEqual([]);
    expect(field(string, { quoted: true, rules: [size("max", 1)] }, '"x"')).toEqual([]);
    for (const value of ["x", "", '"x', ' "x"', "1"]) {
      expect(field(string, quoted, value)).toEqual(["body.a: expected a string that contains a JSON string"]);
    }
    expect(field(integer(), { quoted: true, optional: true, pointer: true }, null)).toEqual([]);
  });

  it("requires a body only if Go does", () => {
    const body: FieldCheck = { name: "body", type: list(string), rules: [size("min", 1)] };
    expect(run({ body }, {})).toEqual(["body: is required"]);
    expect(run({ body: { ...body, optional: true, pointer: true } }, {})).toEqual([]);
    expect(run({ body }, { body: [] })).toEqual(["body: must satisfy the rule min=1"]);
  });

  it("has no trouble with special property names", () => {
    const special = struct({ name: "__proto__", type: string }, { name: "constructor", type: string });
    const send = (body: string) =>
      checkGo({ runtime: "go", body: { name: "body", type: special } }, [], { params: {}, query: new URLSearchParams(), form: [], body });
    expect(send("{}").map((issue) => issue.path)).toEqual(["body.__proto__", "body.constructor"]);
    expect(send('{"__proto__":"x","constructor":"y"}')).toEqual([]);
    const map: ValueCheck = { kind: "map", values: integer() };
    const body = JSON.parse('{"__proto__":"x"}') as unknown;
    expect(run({ body: { name: "body", type: map } }, { body })).toEqual(["body.__proto__: expected a number, got a string"]);
    expect(run({ path: [{ name: "constructor", type: string }] }, {})).toEqual(["constructor: is required"]);
  });

  it("does not run the rules if a type is wrong", () => {
    const type = struct({ name: "a", type: string, rules: [size("min", 3)] }, { name: "b", type: integer() });
    expect(run({ body: { name: "body", type } }, { body: { a: "", b: "" } })).toEqual(["body.b: expected a number, got a string"]);
  });

  it("stops at 1000 issues", () => {
    expect(field(list(integer()), {}, Array(1500).fill(""))).toHaveLength(1000);
    expect(field(list(string), { rules: [dive(size("min", 1))] }, Array(1500).fill(""))).toHaveLength(1000);
  });
});

describe("rules", () => {
  it("counts code points", () => {
    const len = (n: number) => ({ rules: [size("len", n)] });
    expect(field(string, len(1), "😀")).toEqual([]);
    expect(field(string, len(5), "👨‍👩‍👦")).toEqual([]);
    expect(field(string, len(2), "e\u0301")).toEqual([]);
    expect(field(string, len(3), "a\ud800b")).toEqual([]);
    expect(field(string, len(2), "\udc00\ud800")).toEqual([]);
    expect(field(string, len(2), "😀")).toEqual(["body.a: must satisfy the rule len=2"]);
  });

  it("knows all comparisons", () => {
    const passing = (rule: "min" | "max" | "len" | "gt" | "gte" | "lt" | "lte") =>
      [1, 2, 3].filter((n) => field(integer(), { rules: [size(rule, 2)] }, n).length === 0);
    expect(passing("min")).toEqual([2, 3]);
    expect(passing("gte")).toEqual([2, 3]);
    expect(passing("gt")).toEqual([3]);
    expect(passing("max")).toEqual([1, 2]);
    expect(passing("lte")).toEqual([1, 2]);
    expect(passing("lt")).toEqual([1]);
    expect(passing("len")).toEqual([2]);
  });

  it("measures lists and maps by their length", () => {
    expect(field(list(string), { rules: [size("min", 2)] }, ["long text"])).toEqual(["body.a: must satisfy the rule min=2"]);
    const map: ValueCheck = { kind: "map", values: string };
    expect(field(map, { rules: [size("max", 1)] }, { x: "", y: "" })).toEqual(["body.a: must satisfy the rule max=1"]);
    // Both names arrive as "\ufffd".
    expect(field(map, { rules: [size("max", 1)] }, { "\ud800": "", "\ud801": "" })).toEqual([]);
  });

  it("skips zero values with omitempty", () => {
    const rules = [omitempty, size("min", 3)];
    expect(field(string, { rules }, "")).toEqual([]);
    expect(field(integer(), { rules }, 0)).toEqual([]);
    expect(field(string, { rules }, "x")).toEqual(["body.a: must satisfy the rule min=3"]);
    expect(field(string, { rules, optional: true })).toEqual([]);
    expect(field(string, { rules: [size("min", 3)], optional: true })).toEqual(["body.a: must satisfy the rule min=3"]);
    // Not nil, so not empty.
    expect(field(list(string), { rules, optional: true }, [])).toEqual(["body.a: must satisfy the rule min=3"]);
    expect(field(list(string), { rules, optional: true })).toEqual([]);
    expect(field({ kind: "map", values: string }, { rules, optional: true }, {})).toHaveLength(1);
    // An array with a fixed length is zero if its items are.
    expect(field(list(integer(), 2), { rules }, [0, 0])).toEqual([]);
    expect(field(list(integer(), 2), { rules }, [0, 1])).toHaveLength(1);
    expect(field(list(integer(), 2), { rules: [dive(size("min", 1))], optional: true })).toEqual([
      "body.a.0: must satisfy the rule min=1",
      "body.a.1: must satisfy the rule min=1",
    ]);
  });

  it("does not skip pointers to zero values", () => {
    const options: Partial<FieldCheck> = { optional: true, pointer: true, rules: [omitempty, size("min", 3)] };
    expect(field(string, options)).toEqual([]);
    expect(field(string, options, null)).toEqual([]);
    expect(field(string, options, "")).toEqual(["body.a: must satisfy the rule min=3"]);
    const items = list({ kind: "nullable", type: string });
    expect(field(items, { rules: [dive(omitempty, size("min", 1))] }, [null, "", "x"])).toEqual([
      "body.a.1: must satisfy the rule min=1",
    ]);
  });

  it("does not run rules on nil pointers", () => {
    expect(field(string, { optional: true, pointer: true, rules: [size("min", 3)] })).toEqual([]);
    expect(field(list(string), { optional: true, pointer: true, rules: [size("min", 3)] }, null)).toEqual([]);
  });

  it("walks a struct unless the chain stopped", () => {
    const city: FieldCheck = { name: "city", type: string, optional: true, rules: [size("min", 2)] };
    const failed = ["body.a.city: must satisfy the rule min=2"];
    expect(field(struct(city), {}, {})).toEqual(failed);
    expect(field(struct(city), { optional: true })).toEqual(failed);
    expect(field(struct(city), { rules: [{ rule: "stop" }] }, {})).toEqual([]);
    expect(field(struct(city), { rules: [omitempty] }, { city: "" })).toEqual([]);
    expect(field(struct(city), { rules: [omitempty] }, { city: "x" })).toEqual(failed);
    expect(field(struct(city), { pointer: true, optional: true, rules: [omitempty] }, {})).toEqual(failed);
    expect(field(struct(city), { pointer: true, optional: true })).toEqual([]);
    const pointer: FieldCheck = { ...city, pointer: true };
    expect(field(struct(pointer), { rules: [omitempty] }, { city: "" })).toEqual(failed);
    // Whether a text or unknown value is zero cannot be told.
    const other: FieldCheck = { name: "other", type: { kind: "unknown" }, optional: true };
    expect(field(struct(city, other), { rules: [omitempty] }, { other: 1 })).toEqual([]);
  });

  it("looks into lists and maps only below dive", () => {
    const item = struct({ name: "n", type: integer(), rules: [size("gt", 0)] });
    expect(field(list(item), {}, [{ n: 0 }])).toEqual([]);
    expect(field(list(item), { rules: [dive()] }, [{ n: 1 }, { n: 0 }])).toEqual(["body.a.1.n: must satisfy the rule gt=0"]);
    expect(field({ kind: "map", values: item }, { rules: [dive()] }, { x: { n: 0 } })).toEqual([
      "body.a.x.n: must satisfy the rule gt=0",
    ]);
    const nested = { rules: [dive(size("min", 1), dive(size("max", 1)))] };
    expect(field(list(list(string)), nested, [[], ["x", "xx"]])).toEqual([
      "body.a.0: must satisfy the rule min=1",
      "body.a.1.1: must satisfy the rule max=1",
    ]);
    expect(field(list(string), { optional: true, rules: [dive(size("min", 1))] })).toEqual([]);
  });

  it("knows oneof, uuid, and email", () => {
    const oneof = { rules: [{ rule: "oneof", values: ["a", "in review"] }] } satisfies Partial<FieldCheck>;
    expect(field(string, oneof, "in review")).toEqual([]);
    expect(field(string, oneof, "A")).toEqual(["body.a: must satisfy the rule oneof=a 'in review'"]);
    expect(field(integer(), { rules: [{ rule: "oneof", values: ["1", "-2"] }] }, -2)).toEqual([]);
    expect(field(integer(), { rules: [{ rule: "oneof", values: ["1", "-2"] }] }, 2)).toHaveLength(1);
    const uuid = "0189f7a0-1111-7abc-8def-0123456789ab";
    const isUUID = (value: string) => field(string, { rules: [{ rule: "uuid" }] }, value);
    expect(isUUID(uuid)).toEqual([]);
    for (const value of [uuid.toUpperCase(), `${uuid}\n`, ` ${uuid}`, ""]) expect(isUUID(value)).toEqual(["body.a: must satisfy the rule uuid"]);
    expect(field(string, { rules: [{ rule: "email" }] }, "a@")).toEqual([]);
    expect(field(string, { rules: [{ rule: "email" }] }, "a")).toEqual(["body.a: must satisfy the rule email"]);
  });

  it("accepts if one alternative holds", () => {
    const code = { rules: [{ rule: "anyOf", rules: [size("len", 0), size("len", 3)] }, size("max", 2)] } satisfies Partial<FieldCheck>;
    expect(field(string, code, "")).toEqual([]);
    expect(field(string, code, "x")).toEqual(["body.a: must satisfy the rule len=0|len=3"]);
    expect(field(string, code, "xxx")).toEqual(["body.a: must satisfy the rule max=2"]);
  });

  it("skips rules and kinds that it does not know", () => {
    const future = { rule: "future", param: 1 } as unknown as RuleCheck;
    expect(field(string, { rules: [future, size("min", 2)] }, "x")).toEqual(["body.a: must satisfy the rule min=2"]);
    expect(field(string, { rules: [{ rule: "anyOf", rules: [size("min", 2), future] }] }, "x")).toEqual([]);
    const kind = { kind: "future" } as unknown as ValueCheck;
    for (const value of [null, 1, "x", {}]) expect(field(kind, { rules: [size("min", 9)] }, value)).toEqual([]);
    expect(run({ query: [{ name: "a", type: kind }] }, { query: "a=x" })).toEqual([]);
    expect(run({ form: [{ name: "a", type: kind }] }, { form: formOf(["a", new File(["x"], "x")]) })).toEqual([]);
  });

  it("follows recursive types, also very deep ones", () => {
    const node = struct(
      { name: "name", type: string, rules: [size("min", 1)] },
      { name: "next", type: { kind: "ref", type: 0 }, optional: true, pointer: true },
    );
    const body: FieldCheck = { name: "body", type: { kind: "ref", type: 0 } };
    expect(run({ body }, { body: { name: "a", next: { name: "b", next: { name: "" } } } }, [node])).toEqual([
      "body.next.next.name: must satisfy the rule min=1",
    ]);
    const deep = `${'{"name":"a","next":'.repeat(9000)}null${"}".repeat(9000)}`;
    const wire: Wire = { params: {}, query: new URLSearchParams(), form: [], body: deep };
    expect(checkGo({ runtime: "go", body }, [node], wire)).toEqual([]);
  });
});

describe("fixtures", () => {
  const uuid = "0189f7a0-1111-7abc-8def-0123456789ab";

  it("checks a form", () => {
    const check = fixture("form");
    const cover = new File(["x"], "x.png");
    const params = { id: uuid, path: ["ab", "cd"] };
    expect(check({ params, form: formOf(["title", "abc"], ["cover", cover]) })).toEqual([]);
    expect(check({ params: { id: uuid.toUpperCase(), path: ["ab", "c"] }, form: formOf(["title", "ab"], ["page", "-1"], ["cover", cover]) })).toEqual([
      "id: must satisfy the rule uuid",
      "path.1: must satisfy the rule min=2",
      "title: must satisfy the rule min=3",
      "page: must satisfy the rule min=1",
    ]);
    expect(check({ params, form: formOf(["draft", "yes"], ["cover", ""]) })).toEqual([
      "title: is required",
      "draft: expected true or false",
      "cover: expected a file",
    ]);
  });

  it("checks nested structs", () => {
    const check = fixture("nested");
    const body = { kind: "x", root: { name: "r", children: [null, { name: "c", children: [] }], unseen: [{ name: "", children: [] }] }, ignored: { city: "" } };
    expect(check({})).toEqual([]);
    expect(check({ body: null })).toEqual([]);
    expect(check({ body })).toEqual([]);
    expect(check({ body: { ...body, by: "x", home: { city: "x" }, root: { name: "", address: { city: "" }, children: [{ name: "", children: [] }] } } })).toEqual([
      "body.root.name: must satisfy the rule min=1",
      "body.root.address.city: must satisfy the rule min=2",
      "body.root.children.0.name: must satisfy the rule min=1",
      "body.home.city: must satisfy the rule min=2",
    ]);
  });

  it("checks all rules", () => {
    const check = fixture("rules");
    const body = {
      title: "abc", status: "in review", loose: "x", email: "a@b.com", age: 18, level: 2, big: "9223372036854775807", ratio: 0.5,
      score: 0.5, code: "", either: "", tags: ["a"], labels: { x: "y" }, point: [1, 2], at: "2026-01-01T00:00:00Z", data: "", any: null, skipped: "",
    };
    expect(check({ body })).toEqual([]);
    expect(check({ body: { ...body, title: "ab", status: "x", note: "x".repeat(501), owner: uuid.toUpperCase(), age: 150, level: 4, big: "0", code: "1", tags: ["a", ""], labels: {} } })).toEqual([
      "body.title: must satisfy the rule min=3",
      "body.status: must satisfy the rule oneof=draft published 'in review'",
      "body.note: must satisfy the rule max=500",
      "body.owner: must satisfy the rule uuid",
      "body.age: must satisfy the rule lt=150",
      "body.level: must satisfy the rule oneof=1 2 3",
      "body.big: must satisfy the rule gt=0",
      "body.code: must satisfy the rule len=0|len=8",
      "body.tags.1: must satisfy the rule min=1",
      "body.labels: must satisfy the rule min=1",
    ]);
  });
});
