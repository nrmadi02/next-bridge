import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { parseEvents, type StreamEvent } from "../contract/http";
import { type Json, resolveRef } from "./document";

// Compares what the servers of the tests received and sent with an OpenAPI document. See scripts/record-exchanges.mjs.

type Body = { size: number; base64: string };

/** One line of the file that scripts/record-exchanges.mjs writes. */
export type Exchange = {
  request: { method: string; url: string; headers: Record<string, string>; body: Body; complete: boolean };
  response: { status: number; headers: Record<string, string>; body: Body; complete: boolean };
};

/** `about` is the operation and what is wrong. The same problem can have many exchanges. */
export type Problem = { about: string; detail: string };

export type Operation = {
  id: string;
  method: string;
  /** Matches the path of a request. */
  pattern: RegExp;
  names: string[];
  value: Json;
};

/** How many of them were checked. `chunks` are the events of streams with data. */
export type Counts = { requests: number; results: number; errors: number; chunks: number };

const BUILT_IN = [
  ...["BAD_REQUEST", "CONFLICT", "CROSS_ORIGIN_REQUEST", "FORBIDDEN", "INTERNAL_SERVER_ERROR", "NOT_FOUND"],
  ...["PAYLOAD_TOO_LARGE", "TOO_MANY_REQUESTS", "UNAUTHORIZED", "UNSUPPORTED_MEDIA_TYPE", "VALIDATION_ERROR"],
];

/** Without them, `format` is only a remark. A response must also follow it. */
const formats = {
  "date-time": /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/,
  uuid: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
  email: /@/,
};
const integers = { int32: [-(2 ** 31), 2 ** 31 - 1], int64: [-(2 ** 63), 2 ** 63], uint64: [0, 2 ** 64] } as const;

export class Checker {
  readonly operations: Operation[];
  /** By the first part of the operation ID: "go", "ts", or "conformance", which is also in Go. */
  readonly counts: Record<string, Counts> = {};
  /** All parts of the document that have to be used, such as "go.posts.update VERSION_CONFLICT". */
  readonly documented = new Set<string>();
  readonly used = new Set<string>();
  readonly problems: Problem[] = [];
  /** Requests to /api that no operation answers, by method, path, and status. */
  readonly unknown = new Set<string>();
  /** The recorded part of the body is too short for a check of the content. */
  cut = 0;

  readonly #document: Json;
  readonly #requests = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
  readonly #responses = new Ajv2020({ strict: false, allErrors: true, formats });
  readonly #validators = new Map<string, ValidateFunction>();

  constructor(document: Json) {
    this.#document = document;
    for (const [name, [min, max]] of Object.entries(integers)) {
      this.#responses.addFormat(name, { type: "number", validate: (value: number) => Number.isInteger(value) && value >= min && value <= max });
    }
    for (const name of ["double", "float"]) this.#responses.addFormat(name, { type: "number", validate: Number.isFinite });
    this.#responses.addFormat("binary", true);
    this.#requests.addSchema({ $id: "document", components: document.components });
    this.#responses.addSchema({ $id: "document", components: closed(document.components) });

    this.operations = Object.entries<Json>(document.paths).flatMap(([path, methods]) => {
      const names: string[] = [];
      const parameters = Object.values<Json>(methods).flatMap((operation) => operation.parameters ?? []);
      const pattern = path.replace(/\{([^{}]*)\}|[^{}]+/g, (part, name) => {
        if (name === undefined) return part.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
        names.push(name);
        return parameters.some((parameter) => parameter.name === name && /or more segments/.test(parameter.description)) ? "(.+)" : "([^/]+)";
      });
      return Object.entries<Json>(methods).map(([method, value]) => ({
        ...{ id: value.operationId, method: method.toUpperCase(), names, value },
        pattern: new RegExp(`^${document.servers[0].url.replace(/\/$/, "")}${pattern}$`),
      }));
    });
    // "/a/{id}" must not get the requests to "/a/b".
    this.operations.sort((a, b) => a.names.length - b.names.length);
    for (const { id, value } of this.operations) {
      this.counts[runtimeOf(id)] ??= { requests: 0, results: 0, errors: 0, chunks: 0 };
      this.documented.add(`${id} request`);
      for (const [name, response] of Object.entries<Json>(value.responses)) {
        if (name !== "default") this.documented.add(`${id} ${name}`);
        if (response.content?.["text/event-stream"]) this.documented.add(`${id} chunk`);
      }
      // The errors of the operation itself. All others can have the ones of the SDK.
      const { schema } = resolveRef(document, value.responses.default).content["application/json"];
      for (const { properties } of schema.anyOf) if (properties) this.documented.add(`${id} ${properties.code.const}`);
    }
  }

  /** What no exchange has used. */
  get unused(): string[] {
    return [...this.documented].filter((part) => !this.used.has(part)).sort();
  }

  #count(id: string, what: keyof Counts, part: string): void {
    this.counts[runtimeOf(id)]![what]++;
    this.used.add(`${id} ${part}`);
  }

  find({ method, url }: Exchange["request"]): Operation | undefined {
    const path = url.split("?")[0]!;
    // Next.js answers HEAD with the handler for GET.
    return this.operations.find((operation) => operation.method === (method === "HEAD" ? "GET" : method) && operation.pattern.test(path));
  }

  add(exchange: Exchange): void {
    const { request, response } = exchange;
    const operation = this.find(request);
    if (!operation) {
      this.unknown.add(`${request.method} ${request.url.split("?")[0]} ${response.status}`);
      return;
    }
    const code = this.#checkResponse(operation, exchange);
    // With another error, the server can have rejected the request before or while it was read.
    const accepted = code === undefined || !BUILT_IN.includes(code);
    if (accepted && request.complete) this.#checkRequest(operation, request);
  }

  // -------------------------------------------------------------------------
  // Responses
  // -------------------------------------------------------------------------

  /** Returns the code of an error. For an error without one, "". */
  #checkResponse(operation: Operation, { request, response }: Exchange): string | undefined {
    const { id, value } = operation;
    const { status } = response;
    const [type = ""] = (response.headers["content-type"] ?? "").split(";");
    const failed = status >= 400;
    const report = (what: string, detail: unknown = "") => this.#report(`${id}: ${what}`, request, detail);

    const responses: Json = value.responses;
    const name = [String(status), `${Math.floor(status / 100)}XX`, "default"].find((name) => Object.hasOwn(responses, name));
    // "default" is for errors, although a client would also use it for a success without a description.
    if (!name || (!failed && name === "default")) {
      report(`the status ${status} is not in the document`);
      return failed ? "" : undefined;
    }
    const content: Json = resolveRef(this.#document, responses[name]).content ?? {};
    const types = Object.keys(content);
    const at = `response ${name}`;
    if (request.method === "HEAD") return undefined;

    if (types.length === 0) {
      if (response.body.size > 0 || type) report(`${at} has a body`, type);
      this.#count(id, "results", name);
      return undefined;
    }
    const isFile = types[0] === "application/octet-stream";
    // The handler chooses the content type of a file.
    if (!type || (!isFile && !types.includes(type))) {
      report(`${at} has the content type ${type || "(none)"}`, bytesOf(response).toString().slice(0, 200));
      return failed ? "" : undefined;
    }
    if (isFile) {
      if (!response.headers["content-disposition"]) report(`${at} is not a file`);
      this.#count(id, "results", name);
      return undefined;
    }

    if (type === "text/event-stream") {
      if (response.headers["content-encoding"]) return void report(`${at} is compressed`);
      // The caller can have left in the middle of an event.
      const text = bytesOf(response).toString();
      for (const [event, data] of parseEvents(`${text.slice(0, text.lastIndexOf("\n\n"))}\n\n`)) this.#checkEvent(operation, request, event, data);
      this.#count(id, "results", name);
      return undefined;
    }

    if (!response.complete) return failed ? "" : undefined;
    const body = parseJson(bytesOf(response));
    if (body === undefined) report(`${at} is not JSON`);
    else if (failed) this.#count(id, "errors", (body as Json | null)?.code);
    else this.#count(id, "results", name);
    this.#validate(operation, request, "response", ["responses", name, "content", type], body);
    return failed ? String((body as Json)?.code ?? "") : undefined;
  }

  #checkEvent(operation: Operation, request: Exchange["request"], event: StreamEvent[0], data: unknown): void {
    if (event === "data") {
      this.#count(operation.id, "chunks", "chunk");
      this.#validate(operation, request, "response", ["responses", "2XX", "content", "text/event-stream"], data);
    } else if (event === "error") {
      this.#count(operation.id, "errors", (data as Json).code);
      this.#validate(operation, request, "response", ["responses", "default", "content", "application/json"], data);
    } else if (event !== "done" && event !== ":") {
      this.#report(`${operation.id}: the event ${event} is not in the document`, request);
    }
  }

  // -------------------------------------------------------------------------
  // Requests
  // -------------------------------------------------------------------------

  #checkRequest(operation: Operation, request: Exchange["request"]): void {
    const { id, value, pattern, names } = operation;
    const [path = "", search = ""] = request.url.split(/\?(.*)/s);
    const parameters: Json[] = value.parameters ?? [];
    const segments = pattern.exec(path)!.slice(1);
    names.forEach((name, index) => {
      const parameter = parameters.findIndex((parameter) => parameter.in === "path" && parameter.name === name);
      const { schema } = parameters[parameter]!;
      const text = decodeURIComponent(segments[index]!);
      this.#validate(operation, request, "request", ["parameters", String(parameter)], fromText(this.#document, schema, [text]));
    });
    const query = new URLSearchParams(search);
    for (const [index, { name, schema, required, in: source }] of parameters.entries()) {
      if (source !== "query") continue;
      const texts = query.getAll(name);
      if (texts.length > 0) this.#validate(operation, request, "request", ["parameters", String(index)], fromText(this.#document, schema, texts));
      else if (required) this.#report(`${id}: request without the query ${name}`, request);
    }

    this.#count(id, "requests", "request");
    const { requestBody } = value;
    if (!requestBody) return;
    if (request.body.size === 0) {
      if (requestBody.required) this.#report(`${id}: request without a body`, request);
      return;
    }
    const [type = ""] = (request.headers["content-type"] ?? "").toLowerCase().split(";").map((part) => part.trim());
    const media = requestBody.content[type];
    if (!media) return this.#report(`${id}: request with the content type ${type || "(none)"}`, request);
    const at = ["requestBody", "content", type];
    const bytes = Buffer.from(request.body.base64, "base64");
    const isCut = request.body.size > bytes.length;
    if (type === "multipart/form-data") {
      const form = parseForm(bytes, request.headers["content-type"]!);
      const schema = resolveRef(this.#document, media.schema);
      const values = Object.entries<Json>(schema.properties).flatMap(([name, field]) =>
        form.has(name) ? [[name, fromText(this.#document, field, form.get(name)!)]] : [],
      );
      if (isCut) this.cut++;
      return this.#validate(operation, request, "request", at, Object.fromEntries(values));
    }
    if (isCut) return void this.cut++;
    this.#validate(operation, request, "request", at, wellFormed(parseJson(bytes)));
  }

  // -------------------------------------------------------------------------

  #validate(operation: Operation, request: Exchange["request"], side: "request" | "response", at: string[], value: unknown): void {
    const key = `${side} ${operation.id} ${at.join(" ")}`;
    let validate = this.#validators.get(key);
    if (!validate) {
      const media = at.reduce((found: Json, name) => resolveRef(this.#document, found[name]), operation.value);
      const schema = absolute(side === "response" ? closed(media.schema) : media.schema);
      validate = (side === "response" ? this.#responses : this.#requests).compile(schema);
      this.#validators.set(key, validate);
    }
    if (validate(value)) return;
    const where = at[0] === "parameters" ? `${side} parameter ${operation.value.parameters[at[1]!].name}` : `${side} ${at.join(" ")}`;
    const errors = validate.errors!.map(({ instancePath, message, params }) => `${instancePath || "/"} ${message} ${JSON.stringify(params)}`);
    // The place without the numbers of items, so the same problem is reported once.
    const { instancePath, keyword } = validate.errors![0]!;
    this.#report(`${operation.id}: ${where}${instancePath.replace(/\/\d+/g, "/*")}: ${keyword}`, request, `${errors.join("; ")} in ${JSON.stringify(value)}`);
  }

  #report(about: string, { method, url }: Exchange["request"], detail: unknown = ""): void {
    this.problems.push({ about, detail: `${method} ${url}: ${detail}`.slice(0, 1500) });
  }
}

const runtimeOf = (id: string) => id.split(".")[0]!;

/** Every problem once, with the first example and the number of exchanges. */
export function summary(problems: Problem[]): string[] {
  const groups = new Map<string, Problem[]>();
  for (const problem of problems) groups.set(problem.about, [...(groups.get(problem.about) ?? []), problem]);
  return [...groups].map(([about, all]) => `${about} (${all.length}×)\n    ${all[0]!.detail}`);
}

/** With absolute references, a schema can be compiled without the rest of the document. */
function absolute(schema: Json): Json {
  return JSON.parse(JSON.stringify(schema), (key, value) => (key === "$ref" && typeof value === "string" ? `document${value}` : value));
}

/** Also forbids properties that the document does not name, so it cannot leave any out. */
function closed<T>(value: T): T {
  if (Array.isArray(value)) return value.map(closed) as T;
  if (typeof value !== "object" || value === null) return value;
  const copy: Json = Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, closed(inner)]));
  // Not for a property that is called "properties".
  if (copy.type === "object" && typeof copy.properties === "object") copy.additionalProperties ??= false;
  return copy as T;
}

/** What a query, a path, or a form means for the document. A list is a key that is repeated. */
function fromText(document: Json, schema: Json, values: (string | File)[]): unknown {
  const types = typesOf(document, schema);
  if (types.has("array")) {
    const list = [schema, ...(schema.anyOf ?? [])].map((inner: Json) => resolveRef(document, inner)).find(({ type }) => [type].flat().includes("array"))!;
    return values.map((value) => fromText(document, list.items ?? {}, [value]));
  }
  // The first one counts, as in the SDKs. A file is a text for JSON Schema.
  const [value] = values;
  if (typeof value !== "string") return "(file)";
  if (!types.has("string")) {
    if (types.has("boolean") && (value === "true" || value === "false")) return value === "true";
    if ((types.has("number") || types.has("integer")) && /^-?\d/.test(value) && !Number.isNaN(Number(value))) return Number(value);
  }
  return value;
}

function typesOf(document: Json, schema: Json): Set<string> {
  const { type, anyOf = [], enum: values = [] } = resolveRef(document, schema);
  return new Set([...[type ?? []].flat(), ...values.map((value: unknown) => typeof value), ...anyOf.flatMap((inner: Json) => [...typesOf(document, inner)])]);
}

function bytesOf({ headers, body }: Exchange["response"]): Buffer {
  const bytes = Buffer.from(body.base64, "base64");
  if (headers["content-encoding"] === "gzip") return gunzipSync(bytes);
  if (headers["content-encoding"] === "br") return brotliDecompressSync(bytes);
  if (headers["content-encoding"] === "deflate") return inflateSync(bytes);
  return bytes;
}

function parseJson(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString());
  } catch {
    return undefined;
  }
}

/** What Go reads: no half of a surrogate pair. So two keys that JavaScript tells apart can be the same one. */
function wellFormed(value: unknown): unknown {
  if (typeof value === "string") return Buffer.from(value).toString();
  if (Array.isArray(value)) return value.map(wellFormed);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [wellFormed(key), wellFormed(inner)]));
}

/** All values by name. A form can be cut off in the content of its last part. */
function parseForm(bytes: Buffer, contentType: string): Map<string, (string | File)[]> {
  const boundary = /boundary="?([^";]+)/i.exec(contentType)![1]!;
  const form = new Map<string, (string | File)[]>();
  // In latin1, a character is a byte.
  for (const part of `\r\n${bytes.toString("latin1")}`.split(`\r\n--${boundary}`).slice(1)) {
    if (part.startsWith("--")) break;
    const end = part.indexOf("\r\n\r\n");
    if (end < 0) continue;
    const head = Buffer.from(part.slice(0, end), "latin1").toString();
    const disposition = /^content-disposition:.*$/im.exec(head)?.[0] ?? "";
    const name = (/[; ]name="([^"]*)"/.exec(disposition)?.[1] ?? "").replace(/%22/g, '"').replace(/%0A/g, "\n").replace(/%0D/g, "\r");
    // Without the folders, as in the SDKs.
    const filename = /filename="(?:[^"]*\/)?([^"]*)"/.exec(disposition)?.[1];
    const content = Buffer.from(part.slice(end + 4), "latin1");
    // Browsers send this for a file input without a file.
    if (filename === "" && content.length === 0) continue;
    const value = filename === undefined ? content.toString() : new File([], filename);
    form.set(name, [...(form.get(name) ?? []), value]);
  }
  return form;
}
