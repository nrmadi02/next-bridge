import { expect, test } from "@playwright/test";
import { validators } from "../../.next-bridge/generated/manifest.validators";
import { Comparison, describeDifferences, encode, type Issue, type SchemaOutcome } from "./compare";
import { endpoints } from "./endpoints";
import { Generator } from "./generate";
import { Random } from "./random";
import type { GoCheck } from "./slots";

// The same as conformance.test.ts, but in a real browser, because only a browser can say how it encodes a form:
// newlines, lone surrogates, quotes in names, and files without a name.

const { CONFORMANCE_SEED = "next-bridge", CONFORMANCE_FORMS = "600" } = process.env;

test("the browser and Go agree about forms", async ({ page }, { project }) => {
  test.skip(project.name !== "prod", "The validators and the routes are the same in development.");
  const count = Number(CONFORMANCE_FORMS);
  const check = validators.operations["conformance.form.check"] as GoCheck;
  const { samples, broken = {}, leftToServer } = endpoints.form!;
  const generator = new Generator(check, validators, samples, broken);
  const inputs = Array.from({ length: count }, (_, i) => generator.input(new Random(`${CONFORMANCE_SEED} browser ${i}`)));

  await page.goto("/lab");
  await page.waitForFunction(() => window.demo);
  // As one text, because Playwright cannot send files or lone surrogates.
  const json = await page.evaluate(async (encoded) => {
    /** The opposite of `encode`. Only the size of a file matters. */
    const decode = (_key: string, value: any): unknown => {
      if (typeof value !== "object" || value === null) return value;
      if ("$undefined" in value) return undefined;
      if ("$bigint" in value) return BigInt(value.$bigint);
      if ("$number" in value) return Number(value.$number);
      if ("$date" in value) return new Date(value.$date);
      if ("$blob" in value) return new Blob(["x".repeat(value.$blob)]);
      if (!("$file" in value)) return value;
      const [name, type, size] = value.$file;
      return new File(size ? ["x".repeat(size)] : [], name, { type });
    };
    const inputs = JSON.parse(encoded, decode) as any[];
    const { api, unchecked } = window.demo!;
    const issues = (result: { ok: boolean; error?: any }) => {
      if (result.ok) return [];
      if (result.error.code !== "VALIDATION_ERROR") throw result.error;
      return result.error.data.issues;
    };
    // As in schemaOutcome, which is not in the page.
    const schema = api.conformance.form.check.schema();
    const schemaOutcome = (input: any) => {
      const result: any = schema["~standard"].validate(input);
      const issues = (result.issues ?? []).map(({ path, message }: any) => ({ path: path.join("."), message }));
      return { issues, isPromise: result instanceof Promise, isSameValue: result.value === input };
    };
    const outcomes: unknown[] = [];
    let next = 0;
    const work = async () => {
      while (next < inputs.length) {
        const index = next++;
        const input = inputs[index];
        outcomes[index] = {
          browser: issues(await api.conformance.form.check.validate(input)),
          schema: schemaOutcome(input),
          go: issues(await unchecked.conformance.form.check.safe(input)),
        };
      }
    };
    await Promise.all(Array.from({ length: 6 }, work));
    return JSON.stringify(outcomes);
  }, `[${inputs.map(({ input }) => encode(input)).join(",")}]`);

  const comparison = new Comparison(check, validators, leftToServer);
  const outcomes = JSON.parse(json) as { browser: Issue[]; schema: SchemaOutcome; go: Issue[] }[];
  expect(outcomes).toHaveLength(count);
  const differences = outcomes.flatMap(({ browser, schema, go }, index) => {
    const { input, changes } = inputs[index]!;
    const problems = [comparison.add(input, browser, go), comparison.addSchema(input, schema, browser, go)];
    return problems.flatMap((problem) => (problem ? [{ index, problem, changes, input, browser, schema: schema.issues, go }] : []));
  });
  const { accepted, rejected } = comparison;
  console.log(`conformance: forms in the browser: ${accepted} accepted, ${rejected} rejected, ${differences.length} differ`);
  if (differences.length > 0) throw new Error(describeDifferences(CONFORMANCE_SEED, count, differences));
  expect(Math.min(accepted, rejected) / count).toBeGreaterThan(0.15);
});
