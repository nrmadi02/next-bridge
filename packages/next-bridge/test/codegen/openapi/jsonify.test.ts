import { afterAll, describe, expect, it, vi } from "vitest";
import { removeTemporaryFolders } from "../helpers";
import { accepts, compilers, createApp, inline, operation, readSchemas, returning, skippedCompilers, toJson } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
afterAll(removeTemporaryFolders);

const declarations = `
export interface Post { id: string; status: "draft" | "published"; author: { id: string } | null; createdAt: Date; publishedAt?: Date }
export class User {
  name = "";
  createdAt = new Date();
  private password = "";
  protected salt = "";
  #token = "";
  constructor(private readonly secret: string, readonly age: number) {}
  greet(): string { return this.name + this.password + this.salt + this.#token + this.secret; }
}
export class Money {
  constructor(readonly amount: number) {}
  toJSON(): { amount: string; at: Date } { return { amount: String(this.amount), at: new Date() }; }
}
export class Posts extends Array<Post> {}
export enum Color { Red = "red", Blue = "blue" }
export enum Level { Low, High = 5 }
export type Page<T> = { items: T[]; next?: string };
export type Brand<Name> = { readonly __brand: Name };
declare const brand: unique symbol;
export type SymbolBrand = { [brand]: true };
`;

/** For each type, examples of what \`Jsonify\` makes of it, and of what it rejects. */
const cases: Record<string, { type: string; valid: string[]; invalid?: string[] }> = {
  string: { type: "string", valid: ['""'], invalid: ["1", "null"] },
  date: { type: "Date", valid: ['"2026-01-02T03:04:05.000Z"'], invalid: ["1", "{}"] },
  nullable: { type: "string | null", valid: ["null", '"a"'], invalid: ["1"] },
  boolean: { type: "boolean", valid: ["true", "false"], invalid: ["1"] },
  onlyTrue: { type: "true | null", valid: ["true", "null"], invalid: ["false"] },
  literals: { type: '"b" | "a" | 10 | 9 | true', valid: ['"a"', "9", "true"], invalid: ['"c"', "1", "false"] },
  openLiterals: { type: '"a" | (string & {})', valid: ['"a"', '"x"'], invalid: ["1"] },
  template: { type: "`id-${number}`", valid: ['"id-1"'], invalid: ["1"] },
  enumeration: { type: "T.Color", valid: [], invalid: ['"red2"', "1"] },
  numericEnum: { type: "T.Level | null", valid: ["0", "5", "null"], invalid: ["1", '"Low"'] },
  unknown: { type: "unknown", valid: ["1", "null", "[]"] },
  unknownFields: { type: "{ a: unknown; b?: unknown }", valid: ['{ a: 1 }', "{ a: null, b: 2 }"], invalid: ["{}", "[]"] },
  undefinedField: { type: "{ a: string | undefined; b?: Date; c: undefined }", valid: ["{}", '{ a: "" }'], invalid: ["{ a: null }", "{ a: 1 }"] },
  functions: { type: "{ a: 1; f(): void; g: () => void; h: typeof Date; i: symbol; [Symbol.iterator]: 1 }", valid: ["{ a: 1 }"], invalid: ["{ a: 2 }", "{}"] },
  maybeFunction: { type: "{ a: string | (() => void) }", valid: ["{}", '{ a: "" }'], invalid: ["{ a: 1 }"] },
  post: {
    type: "T.Post",
    valid: ['{ id: "1", status: "draft", author: null, createdAt: "2026-01-01T00:00:00Z" }'],
    invalid: ['{ id: "1", status: "gone", author: null, createdAt: "2026-01-01T00:00:00Z" }', '{ id: "1", status: "draft", createdAt: "2026-01-01T00:00:00Z" }'],
  },
  user: { type: "T.User", valid: ['{ name: "", createdAt: "2026-01-01T00:00:00Z", age: 1 }'], invalid: ['{ name: "" }'] },
  toJson: { type: "{ price: T.Money; site: URL }", valid: ['{ price: { amount: "1", at: "2026-01-01T00:00:00Z" }, site: "" }'], invalid: ['{ price: 1, site: "" }'] },
  collections: { type: "{ m: Map<string, number>; s: ReadonlySet<Date> }", valid: ["{ m: {}, s: {} }"], invalid: ["{ m: {} }"] },
  array: { type: "Date[]", valid: ["[]", '["2026-01-01T00:00:00Z"]'], invalid: ["[1]", "{}"] },
  readonlyArray: { type: "readonly number[]", valid: ["[1]"], invalid: ['["a"]'] },
  sparseArray: { type: "(number | undefined | (() => void))[]", valid: ["[1, null]"], invalid: ['["a"]'] },
  emptyArray: { type: "never[]", valid: ["[]"], invalid: ["[1]"] },
  arrayClass: { type: "T.Posts", valid: ["[]"], invalid: ["[1]"] },
  tuple: { type: "[Date, number, undefined]", valid: ['["2026-01-01T00:00:00Z", 1, null]'], invalid: ['["2026-01-01T00:00:00Z", 1]', '["2026-01-01T00:00:00Z", 1, null, 1]'] },
  optionalTuple: { type: "[a: string, b?: number]", valid: ['["a"]', '["a", 1]', '["a", null]'], invalid: ["[]", '["a", "b"]'] },
  restTuple: { type: "[string, ...number[]]", valid: ['["a"]', '["a", 1, 2]'], invalid: ["[]", '["a", "b"]'] },
  middleRest: { type: "[string, ...number[], boolean]", valid: ['["a", true]', '["a", 1, 2, true]'], invalid: ['["a"]', '["a", {}]'] },
  emptyTuple: { type: "[]", valid: ["[]"], invalid: ["[1]"] },
  record: { type: "Record<string, Date>", valid: ["{}", '{ a: "2026-01-01T00:00:00Z" }'], invalid: ["{ a: 1 }", "[]"] },
  numberRecord: { type: "Record<number, string>", valid: ["{}", '{ 1: "a" }'], invalid: ["{ 1: 1 }"] },
  keyRecord: { type: 'Record<"a" | "b", number>', valid: ["{ a: 1, b: 2 }"], invalid: ["{ a: 1 }"] },
  indexAndFields: { type: "{ a: number; [key: string]: number | string }", valid: ['{ a: 1, x: "" }'], invalid: ['{ a: "" }', "{ a: 1, x: true }"] },
  intersection: { type: "{ a: string } & { b: Date }", valid: ['{ a: "", b: "2026-01-01T00:00:00Z" }'], invalid: ['{ a: "" }'] },
  utility: { type: 'Partial<Omit<T.Post, "id">> & Pick<T.Post, "id">', valid: ['{ id: "" }'], invalid: ["{}", '{ id: "", status: "x" }'] },
  generic: { type: "T.Page<T.Post | null>", valid: ["{ items: [null] }"], invalid: ["{ items: [1] }"] },
  brands: { type: '{ a: string & T.Brand<"Id">; b: number & T.SymbolBrand; c: { d: 1 } & T.SymbolBrand }', valid: [], invalid: ["{ a: 1, b: 1, c: { d: 1 } }"] },
  unionOfObjects: {
    type: "{ ok: true; at: Date } | { ok: false; why?: string }",
    valid: ['{ ok: true, at: "2026-01-01T00:00:00Z" }', "{ ok: false }"],
    invalid: ["{ ok: true }", "{ ok: false, why: 1 }"],
  },
  emptyObject: { type: "{}", valid: ["{}"] },
  noProperties: { type: "Record<string, never>", valid: ["{}"], invalid: ["[]"] },
  nullOnly: { type: "null", valid: ["null"], invalid: ["1"] },
  error: { type: "Error", valid: ['{ name: "", message: "" }'], invalid: ["{}"] },
};

/** `{ type: ["object", "null"] }` means the same as `anyOf`, which is needed for a reference. */
function nullable(_key: string, value: any): unknown {
  const [first, second, ...others] = value?.anyOf ?? [];
  const simple = second?.type === "null" && others.length === 0 && typeof first.type === "string" && !first.enum;
  return simple ? { ...first, type: [first.type, "null"] } : value;
}

const examples = Object.entries(cases).map(([name, { type, valid, invalid = [] }]) => {
  const good = valid.map((value) => `  check<Result>(${value});`);
  const bad = invalid.map((value) => `  // @ts-expect-error\n  check<Result>(${value});`);
  return `{\n  type Result = ${type};\n${[...good, ...bad].join("\n")}\n}`;
});

describe.each(compilers)("TypeScript $version", ({ folder }) => {
  it("writes schemas that accept the same values as Jsonify", async () => {
    const types = Object.fromEntries(Object.entries(cases).map(([name, { type }]) => [name, type]));
    const root = await createApp(
      {
        ...returning(types, declarations),
        // The compiler proves that the examples are right. It only looks at files that a route uses.
        "app/api/examples/route.ts": `import "@/lib/examples";\nexport { GET } from "../t/string/route";\n`,
        "lib/examples.ts": `import type { Jsonify } from "next-go-bridge/server";
import type * as T from "./types";
declare function check<T>(value: Jsonify<T>): void;
${examples.join("\n")}`,
        "lib/use.d.ts": `import "./examples";`,
      },
      folder,
    );
    const schemas = await readSchemas(root);
    expect(schemas.warnings).toEqual([]);
    await expect(`${JSON.stringify(toJson(schemas), null, 2)}\n`).toMatchFileSnapshot("golden/types.json");

    const value = (code: string): unknown => new Function(`return (${code});`)();
    for (const [name, { valid, invalid = [] }] of Object.entries(cases)) {
      const { output } = operation(schemas, `t.${name}.get`);
      for (const code of valid) expect(accepts(output!, value(code), schemas), `${name} accepts ${code}`).toBe(true);
      for (const code of invalid) expect(accepts(output!, value(code), schemas), `${name} accepts ${code}`).toBe(false);
    }
  });

  it("writes the same schema for a type and for its Jsonify", async () => {
    const types = Object.entries(cases).flatMap(([name, { type }]) => [
      [name, type],
      [`${name}Json`, `Jsonify<${type}>`],
    ]);
    const schemas = await readSchemas(await createApp(returning(Object.fromEntries(types), declarations), folder));
    // `Jsonify` does not know that the text is a date.
    const plain = (id: string) =>
      JSON.parse(JSON.stringify(inline(operation(schemas, id).output, schemas)).replaceAll(',"format":"date-time"', ""), nullable);
    for (const name of Object.keys(cases)) expect(plain(`t.${name}.get`), name).toEqual(plain(`t.${name}Json.get`));
  });
});

for (const reason of skippedCompilers) it.skip(reason, () => {});
