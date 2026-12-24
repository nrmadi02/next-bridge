import { type BridgeError, createClient } from "next-go-bridge/client";
import { beforeAll, describe, expect, test } from "vitest";
import { manifest } from "../../.next-bridge/generated/manifest.client";
import { validators } from "../../.next-bridge/generated/manifest.validators";
import { Comparison, describeDifferences, type Difference, type FormSchema, type Issue, schemaOutcome } from "./compare";
import { endpoints } from "./endpoints";
import { Generator } from "./generate";
import { Random } from "./random";
import { type GoCheck, type Input, type RuleCheck, rulesOf, type ValueCheck } from "./slots";

// Sends random inputs to the routes in app/api/conformance and compares the answer of Go with that of the
// validators in the browser. The browser must never reject what Go accepts, and has to report the same fields.
// The same goes for schema(), the check for form libraries. schema.test.ts has the inputs that cannot be sent.
// Other seeds and more inputs: CONFORMANCE_SEED=2 CONFORMANCE_INPUTS=5000 pnpm --filter demo test

const DEFAULT_SEED = "next-bridge";
const { DEMO_PROD_URL, CONFORMANCE_SEED = DEFAULT_SEED, CONFORMANCE_INPUTS = "2000" } = process.env;
if (!DEMO_PROD_URL) throw new Error("Run these tests with `pnpm test`, which starts the servers.");

/** Per endpoint. One test runs at a time, so this is also the limit for all of them. */
const CONCURRENCY = 12;
/** Of the inputs of an endpoint, so that neither side is only tested by a few of them. */
const MIN_SHARE = 0.15;

type Operation = {
  validate(input: Input): Promise<{ ok: true } | { ok: false; error: BridgeError }>;
  safe(input: Input): Promise<{ ok: true } | { ok: false; error: BridgeError }>;
  schema(): FormSchema;
};

/** An absolute `basePath` lets the client be used without a page. */
const config = { ...manifest, basePath: DEMO_PROD_URL };
const checked = createClient(config, { validators }).conformance as unknown as Record<string, { check: Operation }>;
const unchecked = createClient(config).conformance as unknown as Record<string, { check: Operation }>;
beforeAll(() => {
  Object.assign(globalThis, { location: { href: "http://client.invalid" }, Request: BrowserRequest });
  console.log(`conformance: seed ${JSON.stringify(CONFORMANCE_SEED)}, ${CONFORMANCE_INPUTS} inputs per endpoint`);
});

/**
 * Encodes forms like browsers. Node sends a file without a name as a text, which is also what a file input
 * without a file has. forms.spec.ts tests the same inputs in a real browser.
 */
class BrowserRequest extends Request {
  constructor(url: string, init: RequestInit) {
    super(url, init.body instanceof FormData ? { ...init, body: encodeForm(init.body) } : init);
  }
}

function encodeForm(form: FormData): Blob {
  const boundary = "----conformance-boundary";
  const newlines = (text: string) => text.replace(/\r\n?|\n/g, "\r\n");
  const quote = (name: string) => `"${name.replace(/\n/g, "%0A").replace(/\r/g, "%0D").replace(/"/g, "%22")}"`;
  const parts: BlobPart[] = [];
  for (const [name, value] of form) {
    parts.push(`--${boundary}\r\nContent-Disposition: form-data; name=${quote(newlines(name))}`);
    if (typeof value === "string") parts.push("\r\n\r\n", newlines(value));
    else parts.push(`; filename=${quote(value.name)}\r\nContent-Type: ${value.type || "application/octet-stream"}\r\n\r\n`, value);
    parts.push("\r\n");
  }
  return new Blob([...parts, `--${boundary}--\r\n`], { type: `multipart/form-data; boundary=${boundary}` });
}

const checkOf = (name: string) => validators.operations[`conformance.${name}.check`] as GoCheck;

describe.each(Object.keys(endpoints))("%s", (name) => {
  test("the browser and Go agree", { timeout: 600_000 }, async () => {
    const check = checkOf(name);
    const { samples, broken = {}, leftToServer } = endpoints[name]!;
    const comparison = new Comparison(check, validators, leftToServer);
    const generator = new Generator(check, validators, samples, broken);
    const differences: Difference[] = [];
    const formSchema = checked[name]!.check.schema();
    const started = Date.now();
    const count = Number(CONFORMANCE_INPUTS);

    let next = 0;
    const work = async () => {
      while (next < count) {
        const index = next++;
        const { input, changes } = generator.input(new Random(`${CONFORMANCE_SEED} ${name} ${index}`));
        const browser = outcomeOf(await checked[name]!.check.validate(input));
        const go = outcomeOf(await unchecked[name]!.check.safe(input));
        const schema = schemaOutcome(formSchema, input);
        const problems = [comparison.add(input, browser, go), comparison.addSchema(input, schema, browser, go)];
        for (const problem of problems) {
          if (problem) differences.push({ index, problem, changes, input, browser, schema: schema.issues, go });
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, work));

    const { accepted, rejected, ahead } = comparison;
    console.log(`conformance: ${name}: ${accepted} accepted, ${rejected} rejected, ${ahead} with more issues from schema(), ${differences.length} differ, ${Date.now() - started} ms`);
    // Soft, so one run shows everything.
    if (differences.length > 0) expect.soft(differences.length, describeDifferences(CONFORMANCE_SEED, count, differences)).toBe(0);

    // The rest is about the inputs, not the validators. The default ones are always the same, but another seed can
    // miss a rare case.
    if (CONFORMANCE_SEED !== DEFAULT_SEED) return;

    // A test that rejects or accepts nearly everything would find nothing.
    expect.soft(Math.min(accepted, rejected) / count).toBeGreaterThan(MIN_SHARE);
    expect.soft(ahead, "inputs with a wrong type and a broken rule").toBeGreaterThan(0);
    const rules = [...rulesOf(check, validators)].map(([key, { pattern }]) => ({ key, pattern }));
    expect.soft(rules.filter(({ key }) => !comparison.failedRules.has(key)), "rules that no input has broken").toEqual([]);
    expect.soft(rules.filter(({ key }) => !comparison.passedRules.has(key)), "rules that no input has passed").toEqual([]);
    const exceptions = Object.entries(leftToServer).flatMap(([pattern, all]) => all.map((what) => `${pattern}: ${what}`));
    expect.soft(exceptions.filter((exception) => !comparison.usedExceptions.has(exception)), "exceptions that are not needed").toEqual([]);
  });
});

test("the endpoints have every rule on every type", () => {
  const sizes: RuleCheck["rule"][] = ["min", "max", "len", "gt", "gte", "lt", "lte"];
  const integers = ["int", "int8", "int16", "int32", "int64", "uint", "uint8", "uint16", "uint32", "uint64"];
  const expected = [
    ...[...sizes, "oneof", "uuid", "email", "anyOf"].map((rule) => `string ${rule}`),
    ...integers.flatMap((format) => [...sizes, "oneof", "anyOf"].map((rule) => `${format} ${rule}`)),
    ...["float64", "array", "map"].flatMap((kind) => [...sizes, "anyOf"].map((rule) => `${kind} ${rule}`)),
  ];
  const kindOf = (type: ValueCheck) => ("format" in type ? type.format : type.kind);
  const found = new Set(
    Object.keys(endpoints).flatMap((name) =>
      [...rulesOf(checkOf(name), validators).values()].map(({ type, rule }) => `${kindOf(type)} ${rule.rule}`),
    ),
  );
  expect(expected.filter((item) => !found.has(item))).toEqual([]);
});

function outcomeOf(result: { ok: true } | { ok: false; error: BridgeError }): Issue[] {
  if (result.ok) return [];
  const { code, data } = result.error as BridgeError<string, { issues: Issue[] }>;
  if (code !== "VALIDATION_ERROR" || data.issues.length === 0) throw result.error;
  return data.issues;
}
