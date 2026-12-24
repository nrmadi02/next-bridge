import { createClient } from "next-go-bridge/client";
import { beforeAll, describe, expect, test } from "vitest";
import { manifest } from "../../.next-bridge/generated/manifest.client";
import { validators } from "../../.next-bridge/generated/manifest.validators";
import { type FormSchema, schemaOutcome } from "./compare";
import { endpoints } from "./endpoints";
import { Generator } from "./generate";
import { Random } from "./random";
import type { GoCheck, Input } from "./slots";

// What conformance.test.ts cannot send: inputs for which a call and validate() throw. A form has such values until it
// is complete, so schema() must report them as issues. And the same form for a route in Go and in TypeScript.

const { DEMO_PROD_URL, CONFORMANCE_SEED = "next-bridge" } = process.env;
if (!DEMO_PROD_URL) throw new Error("Run these tests with `pnpm test`, which starts the servers.");

type Result = { ok: true } | { ok: false; error: { code: string; data: { issues: { path: string }[] } } };
type Operation = { validate(input: unknown): Promise<Result>; safe(input: unknown): Promise<Result>; schema(): FormSchema };
type Routes = { [name: string]: Routes & Operation };

const config = { ...manifest, basePath: DEMO_PROD_URL };
const checked = createClient(config, { validators }) as unknown as Routes;
const unchecked = createClient(config) as unknown as Routes;

// The client only works in a page.
beforeAll(() => void Object.assign(globalThis, { location: { href: "http://client.invalid" } }));

const at = (routes: Routes, id: string) => id.split(".").reduce((found, name) => found[name]!, routes as Routes & Operation);
const operations = Object.keys(manifest.operations).filter((id) => typeof at(checked, id).schema === "function");
const outcome = (operation: Operation, input: unknown) => schemaOutcome(operation.schema(), input);
const pathsOf = (issues: { path: string }[]) => issues.map(({ path }) => path).sort();
const serverPaths = async (operation: Operation, input: unknown) => {
  const result = await operation.safe(input);
  if (result.ok) return [];
  expect(result.error.code).toBe("VALIDATION_ERROR");
  return pathsOf(result.error.data.issues);
};

describe.each(["url", "form"])("conformance.%s: a value that cannot be sent", (name) => {
  const operation = at(checked, `conformance.${name}.check`);
  const check = validators.operations[`conformance.${name}.check`] as GoCheck;
  const { samples, broken = {} } = endpoints[name]!;
  const isList = (field: { type: { kind: string } }) => field.type.kind === "array";
  /** Values for one field, and where the issue has to be. */
  const unsendable = (isPath: boolean, list: boolean, name: string): [value: unknown, path: string][] => {
    const never = [null, NaN, Infinity, new Date(NaN), {}, Symbol("x"), () => {}];
    const items = [...never, undefined, ...(isPath ? ["", ".", ".."] : [])];
    const inList = items.map((item): [unknown, string] => [["ab", item, "ab"], `${name}.1`]);
    if (isPath && list) return [...[...never, undefined, "ab", []].map((value): [unknown, string] => [value, name]), ...inList];
    return [...(isPath ? items : never).map((value): [unknown, string] => [value, name]), ...(list ? inList : [])];
  };
  const mutations = (["path", "query", "form"] as const).flatMap((source) =>
    (check[source] ?? []).flatMap((field) =>
      unsendable(source === "path", isList(field), field.name).map(([value, path]) => ({ name: field.name, value, path })),
    ),
  );

  test("is an issue at its field, and does not change the issues of other fields", async () => {
    const generator = new Generator(check, validators, samples, broken);
    let withOthers = 0;
    for (let index = 0; index < mutations.length * 10; index++) {
      const { name: field, value, path } = mutations[index % mutations.length]!;
      const { input } = generator.input(new Random(`${CONFORMANCE_SEED} schema ${name} ${index}`));
      const changed: Input = { ...input, [field]: value };
      const about = `input ${index}: ${field} = ${Array.isArray(value) ? "a list with " : ""}${String(Array.isArray(value) ? value[1] : value)}`;
      await expect(operation.validate(changed), about).rejects.toThrow(TypeError);

      const { issues, isPromise } = outcome(operation, changed);
      const paths = pathsOf(issues);
      expect(isPromise, about).toBe(false);
      expect(paths, about).toContain(path);
      expect(new Set(paths).size, about).toBe(paths.length);
      const isOther = (at: string) => at !== field && !at.startsWith(`${field}.`);
      const others = pathsOf(outcome(operation, input).issues).filter(isOther);
      expect(paths.filter(isOther), about).toEqual(others);
      if (others.length > 0) withOthers++;
    }
    expect(withOthers).toBeGreaterThan(mutations.length);
  });
});

test("no input makes schema() throw, and it agrees with validate()", async () => {
  const cyclic: Input = {};
  cyclic.body = cyclic;
  let deep: unknown = [];
  for (let i = 0; i < 100_000; i++) deep = [deep];
  const throws = () => {
    throw new Error("no value");
  };
  const wholes: unknown[] = [undefined, null, "", "x", 0, NaN, 1n, true, Symbol("x"), () => {}, [], [null], new Date(NaN), new Map(), {}];
  wholes.push(cyclic, Object.create(null), Object.defineProperty({}, "body", { get: throws, enumerable: true }), new Proxy({}, { ownKeys: throws }));
  const values: unknown[] = [undefined, null, "", NaN, 1n, Symbol("x"), () => {}, [], [null], Array(2), {}, { a: null }, { toJSON: throws }, "\ud800", deep, new File([], "")];

  let thrown = 0;
  let accepted = 0;
  for (const id of operations) {
    const operation = at(checked, id);
    const { path = [], query = [], form = [], body } = (validators.operations[id] ?? {}) as Partial<GoCheck>;
    const isGo = validators.operations[id]?.runtime !== "ts";
    const params = manifest.operations[id as keyof typeof manifest.operations].segments.flatMap((segment) => (typeof segment === "string" ? [] : [segment]));
    const good = Object.fromEntries(params.map(({ name, catchAll }) => [name, catchAll ? ["ab"] : "ab"]));
    const names = isGo ? [...path, ...query, ...form, ...(body ? [body] : [])].map(({ name }) => name) : [...Object.keys(good), "body", "q", "tags"];
    const inputs = [...wholes, ...["other", ...names].flatMap((name) => values.map((value) => ({ ...good, [name]: value })))];
    for (const [index, input] of inputs.entries()) {
      const about = `${id}, input ${index}`;
      let result: any;
      expect(() => (result = operation.schema()["~standard"].validate(input)), about).not.toThrow();
      if (isGo) expect(result, about).not.toBeInstanceOf(Promise);
      result = await result;
      const valid = await operation.validate(input).then(({ ok }) => ok, () => "throws");
      if (valid === true) {
        expect(Object.keys(result), about).toEqual(["value"]);
        expect(result.value, about).toBe(input);
        accepted++;
      } else {
        expect(result.issues?.length, about).toBeGreaterThan(0);
        if (valid === "throws") thrown++;
      }
    }
  }
  expect(operations.length).toBeGreaterThan(30);
  expect(Math.min(thrown, accepted)).toBeGreaterThan(100);
});

describe("the same form for Go and TypeScript", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const body = { title: "abc", status: "draft", tags: ["a"] };
  /** `sent` is false if a call would throw. `late` are the paths that Go reports only after the others are fixed. */
  const cases: { call: string; input: object; paths: string[]; late?: string[]; sent?: false }[] = [
    { call: "create", input: { body: { title: "x", status: "deleted", tags: ["ok", "", ""], note: "n".repeat(501) } }, paths: ["body.title", "body.status", "body.tags.1", "body.tags.2", "body.note"] },
    { call: "create", input: { body: {} }, paths: ["body.title", "body.status", "body.tags"] },
    { call: "create", input: { body: { ...body, title: "x", tags: [null, ""] } }, paths: ["body.title", "body.tags.0", "body.tags.1"], late: ["body.title", "body.tags.1"] },
    { call: "update", input: { id: "1", body: { title: "x", version: NaN } }, paths: ["id", "body.title", "body.version"], late: ["id", "body.title"] },
    { call: "update", input: { id: "", body: { title: "x" } }, paths: ["id", "body.title", "body.version"], sent: false },
    { call: "update", input: { id, body: { title: "abc", version: 2 ** 31 } }, paths: ["body.version"] },
    { call: "list", input: { status: "deleted", limit: 101 }, paths: ["status", "limit"] },
    { call: "list", input: { status: "deleted", limit: NaN, tags: ["a", null] }, paths: ["status", "limit", "tags.1"], sent: false },
    { call: "list", input: { status: null, limit: 0 }, paths: ["status", "limit"], sent: false },
    { call: "update", input: [], paths: [""], sent: false },
  ];

  test.each(["go", "ts"])("%s: every issue is at its field, like on the server", async (runtime) => {
    for (const { call, input, paths, late = [], sent } of cases) {
      const operation = at(checked, `${runtime}.posts.${call}`);
      const about = `${call} ${JSON.stringify(input)}`;
      const { issues, isPromise } = outcome(operation, input);
      expect(isPromise, about).toBe(false);
      expect(pathsOf(issues), about).toEqual([...paths].sort());
      if (sent === false) {
        await expect(operation.validate(input), about).rejects.toThrow(TypeError);
        continue;
      }
      const reported = runtime === "go" ? paths.filter((path) => !late.includes(path)) : paths;
      expect(await serverPaths(at(unchecked, `${runtime}.posts.${call}`), input), about).toEqual([...reported].sort());
    }
  });

  test.each(["go", "ts"])("%s: a valid input is given back as it is, and the server accepts it", async (runtime) => {
    for (const [call, input] of Object.entries({ create: { body }, list: { status: "draft", limit: 100, tags: ["a"] } })) {
      expect(outcome(at(checked, `${runtime}.posts.${call}`), input)).toEqual({ issues: [], isPromise: false, isSameValue: true });
      expect(await serverPaths(at(unchecked, `${runtime}.posts.${call}`), input)).toEqual([]);
    }
  });
});
