import type { Validators } from "next-go-bridge/client";
import type { LeftToServer } from "./endpoints";
import { type GoCheck, type Input, isAbout, isRaw, keyOf, type Slot, slotsOf } from "./slots";

export type Issue = { path: string; message: string };

/** An input about which the browser and Go do not agree. An accepted input has no issues. */
export type Difference = { index: number; problem: string; changes: string[]; input: Input; browser: Issue[]; schema: Issue[]; go: Issue[] };

/** What the check for form libraries returned. */
export type SchemaOutcome = { issues: Issue[]; isPromise: boolean; isSameValue: boolean };

type StandardResult = { value?: unknown; issues?: readonly { message: string; path?: readonly unknown[] }[] };
export type FormSchema = { "~standard": { validate(value: unknown): unknown } };

/** `schema()` of a Go route must answer at once. It also fails if `validate` throws, because it never may. */
export function schemaOutcome(schema: FormSchema, input: unknown): SchemaOutcome {
  const result = schema["~standard"].validate(input) as StandardResult;
  const issues = (result.issues ?? []).map(({ path = [], message }) => ({ path: path.join("."), message }));
  return { issues, isPromise: result instanceof Promise, isSameValue: "value" in result && Object.is(result.value, input) };
}

const isRule = ({ message }: Issue) => message.startsWith("must satisfy the rule ");

/** Compares what the browser and Go say about the same inputs, and counts what was really tested. */
export class Comparison {
  accepted = 0;
  rejected = 0;
  /** Inputs for which `schema()` reported broken rules that Go would only report after other issues are fixed. */
  ahead = 0;
  readonly failedRules = new Set<string>();
  readonly passedRules = new Set<string>();
  /** The entries of `leftToServer` that were needed, as "pattern: what". */
  readonly usedExceptions = new Set<string>();

  constructor(
    private readonly check: GoCheck,
    private readonly validators: Validators,
    private readonly leftToServer: LeftToServer,
  ) {}

  /** Returns what is wrong, or `undefined`. */
  add(input: Input, browser: Issue[], go: Issue[]): string | undefined {
    const slots = new Map<string, Slot[]>();
    for (const slot of slotsOf(this.check, this.validators, input)) slots.set(slot.path, [...(slots.get(slot.path) ?? []), slot]);

    if (this.isQueryLost(input)) {
      if (go.length === 0) this.accepted++;
      else this.rejected++;
      return browser.length > 0 ? "the browser checks a query of which Next can lose values" : undefined;
    }
    if (go.length === 0) {
      this.accepted++;
      if (browser.length > 0) return "the browser rejects what Go accepts";
      for (const slot of [...slots.values()].flat()) this.addPassed(slot);
      return undefined;
    }
    this.rejected++;

    // Multisets. The same message first, because one path can have issues of several rules, such as those of a
    // key and its value.
    const onlyGo = [...go];
    let onlyBrowser = browser.filter((issue) => !remove(onlyGo, ({ path, message }) => path === issue.path && message === issue.message));
    onlyBrowser = onlyBrowser.filter((issue) => !remove(onlyGo, ({ path }) => path === issue.path));

    const exceptions = onlyGo.map((issue) => this.exceptionFor(issue, slots.get(issue.path) ?? []));
    const missing = onlyGo.filter((_, i) => exceptions[i] === undefined);
    if (missing.length > 0) return `the browser does not report ${list(missing)}`;

    for (const exception of exceptions) this.usedExceptions.add(exception!);

    // Go stopped before the rules, because of a content that the browser does not check. So the browser is one
    // step ahead, and only the issues of its rules can be missing in Go.
    const stopped = exceptions.some((exception) => /: (content|json\.Number)$/.test(exception ?? ""));
    const unexpected = stopped ? onlyBrowser.filter((issue) => !isRule(issue)) : onlyBrowser;
    if (unexpected.length > 0) return `Go does not report ${list(unexpected)}`;

    for (const issue of browser) {
      if (!go.some(({ path, message }) => path === issue.path && isRule({ path, message }))) continue;
      for (const slot of slots.get(issue.path) ?? []) {
        const rule = slot.live && slot.rules.find((rule) => isAbout(rule, issue.message));
        if (rule && go.some(({ path, message }) => path === issue.path && isAbout(rule, message))) this.failedRules.add(keyOf(slot, rule));
      }
    }
    return undefined;
  }

  /** Compares `schema()` with `validate`, whose issues are `browser`, and with Go. Returns what is wrong, or `undefined`. */
  addSchema(input: Input, { issues, isPromise, isSameValue }: SchemaOutcome, browser: Issue[], go: Issue[]): string | undefined {
    if (isPromise) return "schema() gives a promise";
    if (go.length === 0 && issues.length > 0) return "schema() rejects what Go accepts";
    if (browser.length === 0 && issues.length > 0) return "schema() rejects what validate() accepts";
    if (browser.length > 0 && issues.length === 0) return "schema() accepts what validate() rejects";
    if (issues.length === 0 && !isSameValue) return "schema() does not give back the same object";

    const paths = new Set(issues.map(({ path }) => path));
    const repeated = issues.filter(({ path }, i) => issues.findIndex((issue) => issue.path === path) !== i);
    if (repeated.length > 0) return `schema() repeats ${list(repeated)}`;
    const lost = browser.filter(({ path, message }) => !issues.some((issue) => issue.path === path && issue.message === message));
    if (lost.length > 0) return `schema() does not report ${list(lost)}, but validate() does`;

    if (!this.isQueryLost(input)) {
      const slots = slotsOf(this.check, this.validators, input);
      const missing = go.filter((issue) => !paths.has(issue.path) && !this.exceptionFor(issue, slots.filter(({ path }) => path === issue.path)));
      if (missing.length > 0) return `schema() does not report ${list(missing)}, but Go does`;
    }

    // It may only have more than validate() if that stopped before the rules, and then only rules.
    const more = issues.filter(({ path, message }) => !browser.some((issue) => issue.path === path && issue.message === message));
    const unexpected = browser.every(isRule) ? more : more.filter((issue) => !isRule(issue));
    if (unexpected.length > 0) return `validate() does not report ${list(unexpected)}, but schema() does`;
    if (more.length > 0) this.ahead++;
    return undefined;
  }

  /** Next loses values of a query that has a name like `__proto__`, so the browser leaves everything to the server. */
  private isQueryLost(input: Input): boolean {
    return this.check.query !== undefined && Object.keys(input).some((name) => name in {});
  }

  private exceptionFor({ path, message }: Issue, slots: Slot[]): string | undefined {
    // There is no place for an issue about the whole request, or about one byte of a `[]byte`.
    const patterns = slots.length > 0 ? slots : [{ pattern: path.replace(/\.\d+$/, ".*"), value: undefined, source: undefined }];
    for (const { pattern, value, source } of patterns) {
      for (const what of this.leftToServer[pattern] ?? []) {
        const [, isNil, rule = what] = /^(nil: )?(.*)$/.exec(what)!;
        let matches: boolean;
        if (what === "content") {
          // A value of a wrong type must be reported by the browser, unless encoding/json decides about it.
          const isText = ["string", "number", "bigint", "boolean"].includes(typeof value) || value instanceof Date;
          matches = !isRule({ path, message }) && (source === "body" ? typeof value === "string" || value instanceof Date : isText);
          matches ||= message.startsWith("json: ");
        } else if (what === "json.Number") {
          matches = !isRule({ path, message });
        } else if (what === "email") {
          matches = /^must satisfy the rule (uuid\|)?email$/.test(message) && String(value).includes("@");
        } else if (what === "Validate") {
          matches = !isRule({ path, message });
        } else {
          matches = message === `must satisfy the rule ${rule}` && (!isNil || !hasValue(value));
        }
        if (matches) return `${pattern}: ${what}`;
      }
    }
    return undefined;
  }

  /** An accepted input has passed all rules of its values, except behind "omitempty" for an empty one. */
  private addPassed(slot: Slot): void {
    const { live, value, rules } = slot;
    if (!live || !hasValue(value)) return;
    const text = isRaw(value) ? value.rawJSON : typeof value === "object" ? "an object" : String(value);
    const isEmpty = text === "" || Number(text) === 0;
    for (const rule of rules) {
      if (rule.rule === "stop" || (rule.rule === "omitempty" && isEmpty)) return;
      if (rule.rule !== "omitempty") this.passedRules.add(keyOf(slot, rule));
    }
  }
}

/** Numbers that are not finite and invalid dates are null in JSON. */
function hasValue(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  return value !== undefined && value !== null && !(value instanceof Date && Number.isNaN(value.getTime()));
}

function remove<T>(items: T[], matches: (item: T) => boolean): boolean {
  const index = items.findIndex(matches);
  if (index >= 0) items.splice(index, 1);
  return index >= 0;
}

const list = (issues: Issue[]) => issues.slice(0, 20).map(({ path, message }) => `${JSON.stringify(path)} (${message})`).join(", ");

/**
 * JSON in which nothing is lost. What JSON does not have is an object with one property that starts with "$".
 * The browser test also sends its inputs like this.
 */
export function encode(value: unknown): string {
  if (Array.isArray(value)) return `[${Array.from(value, encode).join(",")}]`;
  if (value === undefined) return '{"$undefined":0}';
  if (typeof value === "bigint") return `{"$bigint":"${value}"}`;
  if (typeof value === "number") {
    return Object.is(value, -0) || !Number.isFinite(value) ? `{"$number":"${Object.is(value, -0) ? "-0" : value}"}` : String(value);
  }
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  if (isRaw(value)) return `{"$raw":${JSON.stringify(value.rawJSON)}}`;
  if (value instanceof Date) return `{"$date":${JSON.stringify(value)}}`;
  if (value instanceof File) return `{"$file":${JSON.stringify([value.name, value.type, value.size])}}`;
  if (value instanceof Blob) return `{"$blob":${value.size}}`;
  return `{${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}:${encode(item)}`).join(",")}}`;
}

/** At most five. The shortest one of each problem, because it is the easiest to understand. */
export function describeDifferences(seed: string, count: number, differences: Difference[]): string {
  const texts = new Map<string, string>();
  for (const { index, problem, changes, input, browser, schema, go } of differences) {
    const text = [
      `Input ${index}: ${problem}`,
      `  changed: ${changes.map((change) => JSON.stringify(change)).join(", ") || "nothing"}`,
      `  browser: ${list(browser) || "accepted"}`,
      `  schema:  ${list(schema) || "accepted"}`,
      `  Go:      ${list(go) || "accepted"}`,
      `  input:   ${encode(input)}`,
    ].join("\n");
    if (text.length < (texts.get(problem)?.length ?? Infinity)) texts.set(problem, text);
  }
  const shown = [...texts.values()].sort((a, b) => a.length - b.length).slice(0, 5);
  return `Seed ${JSON.stringify(seed)}: ${differences.length} of ${count} inputs differ:\n\n${shown.join("\n\n")}`;
}
