import type { NextOptions, OpMeta, RouteParam } from "../codegen/ir";

export type BridgeRequest = {
  /** With the query. */
  path: string;
  /** The path parameters as the server gets them. An absent optional catch-all has no key. */
  params: Record<string, string | string[]>;
  query: URLSearchParams;
  body: string | FormData | undefined;
};

/**
 * Called for a value that cannot be sent. If it returns, the value is left out. An element of a list is replaced
 * by `placeholder` instead, so that the others keep their index.
 */
export type Reject = (path: string, what: string, problem: string) => void;

const placeholder = "_";

/**
 * Splits the input of a call into a URL path with query, and a body, which is JSON or a form.
 * Wrong usage throws a `TypeError`. Missing query, form, or body fields are left to the server, because the
 * manifest does not say which ones are required. With `reject`, a value in the path, query, or form that cannot be
 * sent does not throw.
 */
export function buildRequest(
  config: NextOptions,
  op: OpMeta,
  input: unknown,
  reject: Reject = (_path, what, problem) => {
    throw fail(op, `${what} ${problem}`);
  },
): BridgeRequest {
  const values = toValues(op, input);
  const params: BridgeRequest["params"] = {};
  const path = config.basePath + buildPath(config, op, values, params, reject);

  if (op.input === "form") return { path, params, query: new URLSearchParams(), body: buildForm(op, values, reject) };

  let body: string | undefined;
  if (op.body && values.get("body") !== undefined) {
    body = JSON.stringify(values.get("body"));
    if (body === undefined) throw fail(op, '"body" cannot be converted to JSON');
  }

  const query = buildQuery(op, values, reject);
  const search = query.toString();
  return { path: search ? `${path}?${search}` : path, params, query, body };
}

function toValues(op: OpMeta, input: unknown): Map<string, unknown> {
  if (input === undefined) return new Map();
  const values = expandInput(op, input);
  if (typeof values === "object" && values !== null && !Array.isArray(values)) {
    return new Map(Object.entries(values));
  }
  throw fail(op, `input must be an object, got ${describe(input)}`);
}

/** Turns the short form of an input into an object. Anything else is returned as it is. */
export function expandInput(op: OpMeta, input: unknown): unknown {
  const params = paramsOf(op);
  if (isScalar(input) && params.length === 1 && params[0]?.catchAll === false) {
    return { [params[0].name]: input };
  }
  return input;
}

/** Also fills `params`. */
function buildPath(
  config: NextOptions,
  op: OpMeta,
  values: Map<string, unknown>,
  params: BridgeRequest["params"],
  reject: Reject,
): string {
  const segments = op.segments.flatMap((segment) => {
    if (typeof segment === "string") return encodeURIComponent(segment);
    const { name, catchAll } = segment;
    const value = values.get(name);
    if (!catchAll) {
      const text = segmentText(reject, name, value);
      if (text === undefined) return [];
      params[name] = received(text);
      return encodeURIComponent(text);
    }

    if (value === undefined && catchAll === "optional") return [];
    if (!Array.isArray(value)) {
      reject(name, `path parameter "${name}"`, `must be an array, got ${describe(value)}`);
      return [];
    }
    if (value.length === 0 && catchAll === "required") {
      reject(name, `path parameter "${name}"`, "must have at least one element");
      return [];
    }
    // Array.from also visits holes.
    const texts = Array.from(value, (item, i) => segmentText(reject, `${name}.${i}`, item) ?? placeholder);
    if (texts.length > 0) params[name] = texts.map(received);
    return texts.map((text) => encodeURIComponent(text));
  });

  const path = `/${segments.join("/")}`;
  // With `trailingSlash`, Next redirects "/a" to "/a/", but "/a.b/" to "/a.b".
  return config.trailingSlash && !segments.at(-1)?.includes(".") ? `${path}/` : path;
}

/** Next removes this internal prefix from the value of every path parameter. */
const received = (text: string) => text.replace(/^_NEXTSEP_/, "");

function segmentText(reject: Reject, path: string, value: unknown): string | undefined {
  const what = `path parameter "${path}"`;
  const text = toText(reject, path, what, value);
  // encodeURIComponent keeps dots, and URL parsers resolve these segments.
  if (text === "" || text === "." || text === "..") {
    reject(path, what, `must not be ${JSON.stringify(text)}`);
    return undefined;
  }
  // encodeURIComponent throws a URIError for these.
  if (text !== undefined && /\p{Surrogate}/u.test(text)) {
    reject(path, what, "must not contain half of a surrogate pair");
    return undefined;
  }
  return text;
}

function buildQuery(op: OpMeta, values: Map<string, unknown>, reject: Reject): URLSearchParams {
  const query = new URLSearchParams();
  if (op.input !== "query") return query;
  for (const { name, path, value } of fieldsOf(op, values)) {
    const text = toText(reject, path, `query parameter "${name}"`, value) ?? (path === name ? undefined : placeholder);
    if (text !== undefined) query.append(name, text);
  }
  return query;
}

function buildForm(op: OpMeta, values: Map<string, unknown>, reject: Reject): FormData {
  const form = new FormData();
  for (const { name, path, value } of fieldsOf(op, values)) {
    if (value instanceof Blob) {
      form.append(name, value);
      continue;
    }
    const text =
      toText(reject, path, `form field "${name}"`, value, "a file, string") ?? (path === name ? undefined : placeholder);
    if (text !== undefined) form.append(name, text);
  }
  return form;
}

/** The values that belong to neither the path nor the JSON body. An array gives one entry per element. */
function* fieldsOf(
  op: OpMeta,
  values: Map<string, unknown>,
): Generator<{ name: string; path: string; value: unknown }> {
  const params = new Set(paramsOf(op).map((param) => param.name));
  for (const [name, value] of values) {
    if (value === undefined || params.has(name) || (op.body && name === "body")) continue;
    if (!Array.isArray(value)) yield { name, path: name, value };
    // Array.from also visits holes.
    else for (const [i, item] of Array.from(value).entries()) yield { name, path: `${name}.${i}`, value: item };
  }
}

/** Dates become ISO strings, as in JSON. Values without a faithful text form are rejected. */
function toText(reject: Reject, path: string, what: string, value: unknown, allowed = "a string"): string | undefined {
  if (isScalar(value) && (typeof value !== "number" || Number.isFinite(value))) {
    return String(value);
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  reject(path, what, `must be ${allowed}, finite number, boolean, or date, got ${describe(value)}`);
  return undefined;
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
