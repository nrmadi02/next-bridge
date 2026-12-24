import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { NextOptions, OpMeta, TsCheck, Validators } from "../codegen/ir";
import { chain, issuesOf, type MaybePromise, type Validated, validateFieldsNow, validateNow } from "../schema";
import { BridgeError, type BuiltInErrors, type ValidationIssue } from "./errors";
import { type BridgeRequest, buildRequest } from "./request";
import type { SchemaOptions } from "./types";
import { checkGo, type Wire, wireForm } from "./validate";

export type InputError = BridgeError<"VALIDATION_ERROR", BuiltInErrors["VALIDATION_ERROR"]>;

/**
 * Returns the error that the server would send for this request, if the browser can tell. It is a promise only if
 * a schema is asynchronous. With `all`, the error also has the issues that Go reports only after others are fixed.
 */
export type Check = (op: OpMeta, request: BridgeRequest, all?: boolean) => MaybePromise<InputError | undefined>;

export function createCheck({ types, operations }: Validators): Check {
  return (op, { params, query, body }, all) => {
    // On a route with path parameters, Next loses values of a query that has a name like "__proto__" or one of its
    // own. What is left can be valid, so only the server can decide.
    if ([...query.keys()].some((name) => name in {} || /^(nxt[PI]|nextInternalLocale$)/.test(name))) return undefined;
    const check = operations[op.id];
    const wire: Wire = {
      params,
      query,
      form: body instanceof FormData ? wireForm(body) : [],
      body: typeof body === "string" ? body : undefined,
    };
    let issues: MaybePromise<ValidationIssue[]> = [];
    if (check?.runtime === "go") {
      // Go cannot tell an empty parameter from a missing one.
      const present = Object.entries(params).filter(([, value]) => String(value) !== "");
      issues = checkGo(check, types, { ...wire, params: Object.fromEntries(present) }, all);
    } else if (check?.runtime === "ts") {
      issues = checkTs(check, wire);
    }
    return chain(issues, (issues) => {
      if (issues.length === 0) return undefined;
      return new BridgeError("VALIDATION_ERROR", "The input is not valid", {
        status: undefined,
        data: { issues },
        operation: op.id,
      });
    });
  };
}

/** The check of an operation for form libraries. No input makes `validate` throw. */
export function buildSchema(config: NextOptions, op: OpMeta, check: Check, options?: SchemaOptions): StandardSchemaV1 {
  const failure = (issues: ValidationIssue[]): StandardSchemaV1.FailureResult => ({
    issues: issues.map((issue) => ({
      message: options?.message?.(issue) ?? issue.message,
      path: issue.path === "" ? [] : issue.path.split("."),
    })),
  });

  const validate = (value: unknown): MaybePromise<StandardSchemaV1.Result<unknown>> => {
    // Values that a call would reject with a TypeError. A form often has some until it is complete.
    const unsendable = new Map<string, ValidationIssue>();
    let error: MaybePromise<InputError | undefined>;
    try {
      const request = buildRequest(config, op, value, (path, _what, message) => unsendable.set(path, { path, message }));
      error = check(op, request, true);
    } catch (cause) {
      // The input as a whole is unusable, for example because it is not an object or has no JSON.
      return failure([{ path: "", message: cause instanceof Error ? cause.message : "The input cannot be read" }]);
    }
    return chain(error, (error) => {
      // The check did not see the values that cannot be sent, so what it says about them is wrong.
      const others = error?.data.issues.filter(({ path }) => !unsendable.has(path)) ?? [];
      const issues = [...unsendable.values(), ...others];
      return issues.length > 0 ? failure(issues) : { value };
    });
  };
  return { "~standard": { version: 1, vendor: "next-bridge", validate } };
}

function checkTs(check: TsCheck, wire: Wire): MaybePromise<ValidationIssue[]> {
  const { params, query, body, form, arrays = [] } = check;
  const results = [
    params && attempt(() => validateNow(params, wire.params, "")),
    query && attempt(() => validateFieldsNow(query, wire.query, arrays)),
    body && attempt(() => validateNow(body, wire.body && JSON.parse(wire.body), "body")),
    form && attempt(() => validateFieldsNow(form, wire.form.map(withoutBom), arrays)),
  ];
  const isReady = (result: (typeof results)[number]): result is Validated | undefined => !(result instanceof Promise);
  return results.every(isReady) ? issuesOf(results) : Promise.all(results).then(issuesOf);
}

/** A schema that fails in the browser may work on the server, so only the server can decide. */
function attempt(run: () => MaybePromise<Validated>): MaybePromise<Validated | undefined> {
  try {
    const result = run();
    return result instanceof Promise ? result.catch(() => undefined) : result;
  } catch {
    return undefined;
  }
}

/** The form parser of Node removes a byte order mark from the beginning of every text. */
function withoutBom([name, value]: Wire["form"][number]): [string, string | File] {
  const strip = (text: string) => text.replace(/^\ufeff/, "");
  if (typeof value !== "string") {
    const filename = strip(value.name);
    return [strip(name), filename === value.name ? value : new File([value], filename, { type: value.type })];
  }
  // Some versions of Node remove a second one.
  if (value.startsWith("\ufeff\ufeff")) throw new Error("not known");
  return [strip(name), strip(value)];
}
