import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { ValidationIssue } from "./client/errors";

// Runs the schemas of an endpoint in TypeScript. The server and the browser both use it, so that they
// agree. It must not import code that only works on one of them.

/** Keeps the response small if a large array is wrong in every element. Same as the Go SDK. */
const MAX_ISSUES = 1000;

export type Validated = { value?: unknown; issues?: ValidationIssue[] };

/** A promise only if a schema is asynchronous. */
export type MaybePromise<T> = T | Promise<T>;

/** Like `await`, but continues at once if there is nothing to wait for. */
export function chain<T, R>(value: T | PromiseLike<T>, next: (value: T) => MaybePromise<R>): MaybePromise<R> {
  // Like `await`, this accepts the promises of other libraries.
  return typeof (value as PromiseLike<T> | undefined)?.then === "function"
    ? Promise.resolve(value).then(next)
    : next(value as T);
}

/** For the server. Always a promise, so that a schema that throws is a rejection like any other. */
export async function validate(...args: Parameters<typeof validateNow>): Promise<Validated> {
  return validateNow(...args);
}

/** For the server, like `validate`. */
export async function validateFields(...args: Parameters<typeof validateFieldsNow>): Promise<Validated> {
  return validateFieldsNow(...args);
}

/** `root` is prepended to every path. A problem with the value as a whole has `root` as its path. */
export function validateNow(schema: StandardSchemaV1, value: unknown, root: "" | "body"): MaybePromise<Validated> {
  return chain(schema["~standard"].validate(value), (result): Validated => {
    if (!result.issues) return { value: result.value };
    return {
      issues: result.issues.map((issue) => ({
        path: [...(root ? [root] : []), ...pathOf(issue)].join("."),
        message: issue.message,
      })),
    };
  });
}

/** Reads the names in `arrays` as lists, and the first value of all others. */
export function validateFieldsNow(
  schema: StandardSchemaV1,
  fields: Iterable<[name: string, value: unknown]>,
  arrays: readonly string[],
): MaybePromise<Validated> {
  // One pass, because get() and getAll() search all fields, which is slow for a form with many names.
  const values = new Map<string, unknown>();
  const lists = new Map(arrays.map((name) => [name, [] as unknown[]]));
  for (const [name, field] of fields) {
    const list = lists.get(name);
    list?.push(field);
    if (!values.has(name)) values.set(name, list ?? field);
  }
  // fromEntries defines own properties, so a name like "__proto__" is harmless.
  const value: Record<string, unknown> = Object.fromEntries(values);
  const missing = arrays.filter((name) => !values.has(name));
  return chain(validateNow(schema, value, ""), (result) => {
    if (!result.issues || missing.length === 0) return result;

    // An empty array sends no key at all. If the schema does not accept that, the caller sent `[]`.
    const rejected = missing.filter((name) => result.issues?.some(({ path }) => path === name || path.startsWith(`${name}.`)));
    if (rejected.length === 0) return result;
    return validateNow(schema, { ...value, ...Object.fromEntries(rejected.map((name) => [name, []])) }, "");
  });
}

/** The issues of all parts of a request, in their order. */
export function issuesOf(results: (Validated | undefined)[]): ValidationIssue[] {
  return results.flatMap((result) => result?.issues ?? []).slice(0, MAX_ISSUES);
}

function pathOf(issue: StandardSchemaV1.Issue): string[] {
  return (issue.path ?? []).map((segment) => String(typeof segment === "object" ? segment.key : segment));
}
