import type { NextOptions, OpMeta, RouteParam } from "../codegen/ir";

/**
 * Splits the input of a call into a URL path with query, and a body, which is JSON or a form.
 * Wrong usage throws a `TypeError`. Missing query, form, or body fields are left to the server, because the
 * manifest does not say which ones are required.
 */
export function buildRequest(
  config: NextOptions,
  op: OpMeta,
  input: unknown,
): { path: string; body: string | FormData | undefined } {
  const values = toValues(op, input);
  const path = config.basePath + buildPath(config, op, values);

  if (op.input === "form") return { path, body: buildForm(op, values) };

  let body: string | undefined;
  if (op.body && values.get("body") !== undefined) {
    body = JSON.stringify(values.get("body"));
    if (body === undefined) throw fail(op, '"body" cannot be converted to JSON');
  }

  const query = op.input === "query" ? buildQuery(op, values) : "";
  return { path: query ? `${path}?${query}` : path, body };
}

function toValues(op: OpMeta, input: unknown): Map<string, unknown> {
  if (input === undefined) return new Map();
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    return new Map(Object.entries(input));
  }
  const params = paramsOf(op);
  if (isScalar(input) && params.length === 1 && params[0]?.catchAll === false) {
    return new Map([[params[0].name, input]]);
  }
  throw fail(op, `input must be an object, got ${describe(input)}`);
}

function buildPath(config: NextOptions, op: OpMeta, values: Map<string, unknown>): string {
  const segments = op.segments.flatMap((segment) => {
    if (typeof segment === "string") return encodeURIComponent(segment);
    const { name, catchAll } = segment;
    const value = values.get(name);
    if (!catchAll) return encodeSegment(op, name, value);

    if (value === undefined && catchAll === "optional") return [];
    if (!Array.isArray(value)) {
      throw fail(op, `path parameter "${name}" must be an array, got ${describe(value)}`);
    }
    if (value.length === 0 && catchAll === "required") {
      throw fail(op, `path parameter "${name}" must have at least one element`);
    }
    // Array.from also visits holes.
    return Array.from(value, (item, i) => encodeSegment(op, `${name}.${i}`, item));
  });

  const path = `/${segments.join("/")}`;
  // With `trailingSlash`, Next redirects "/a" to "/a/", but "/a.b/" to "/a.b".
  return config.trailingSlash && !segments.at(-1)?.includes(".") ? `${path}/` : path;
}

function encodeSegment(op: OpMeta, name: string, value: unknown): string {
  const text = toText(op, `path parameter "${name}"`, value);
  // encodeURIComponent keeps dots, and URL parsers resolve these segments.
  if (text === "" || text === "." || text === "..") {
    throw fail(op, `path parameter "${name}" must not be ${JSON.stringify(text)}`);
  }
  return encodeURIComponent(text);
}

function buildQuery(op: OpMeta, values: Map<string, unknown>): string {
  const query = new URLSearchParams();
  for (const [name, value] of fieldsOf(op, values)) {
    query.append(name, toText(op, `query parameter "${name}"`, value));
  }
  return query.toString();
}

function buildForm(op: OpMeta, values: Map<string, unknown>): FormData {
  const form = new FormData();
  for (const [name, value] of fieldsOf(op, values)) {
    if (value instanceof Blob) form.append(name, value);
    else form.append(name, toText(op, `form field "${name}"`, value, "a file, string"));
  }
  return form;
}

/** The values that belong to neither the path nor the JSON body. An array gives one entry per element. */
function* fieldsOf(op: OpMeta, values: Map<string, unknown>): Generator<[string, unknown]> {
  const params = new Set(paramsOf(op).map((param) => param.name));
  for (const [name, value] of values) {
    if (value === undefined || params.has(name) || (op.body && name === "body")) continue;
    for (const item of Array.isArray(value) ? Array.from(value) : [value]) yield [name, item];
  }
}

/** Dates become ISO strings, as in JSON. Values without a faithful text form are rejected. */
function toText(op: OpMeta, what: string, value: unknown, allowed = "a string"): string {
  if (isScalar(value) && (typeof value !== "number" || Number.isFinite(value))) {
    return String(value);
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  throw fail(op, `${what} must be ${allowed}, finite number, boolean, or date, got ${describe(value)}`);
}

function isScalar(value: unknown): value is string | number | boolean | bigint {
  return ["string", "number", "boolean", "bigint"].includes(typeof value);
}

function paramsOf(op: OpMeta): RouteParam[] {
  return op.segments.filter((segment) => typeof segment !== "string");
}

function describe(value: unknown): string {
  if (value === null || typeof value === "number") return String(value);
  if (Array.isArray(value)) return "an array";
  if (value instanceof Date) return "an invalid date";
  return typeof value;
}

export function fail(op: OpMeta, message: string): TypeError {
  return new TypeError(`next-bridge: ${op.id}: ${message}`);
}
