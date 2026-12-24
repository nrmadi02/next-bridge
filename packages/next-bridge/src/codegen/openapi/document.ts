import type { NextOptions, RouteIR, RouteParam } from "../ir";
import { assignNames, type NameEntry, pascalCase } from "../names";
import { compare } from "../text";
import type { ApiSchemas, JsonSchema, OperationSchemas, SchemaField } from "./types";

/** An OpenAPI 3.1 document. Only the parts that the command itself looks at have a type. */
export type OpenApiDocument = { "x-generated-by": typeof generator; [key: string]: unknown };

/** The value of `x-generated-by`. A file without it was not written by this command. */
export const generator = "next-go-bridge";

export type DocumentOptions = {
  routes: RouteIR[];
  /** Together, they describe all routes. */
  schemas: { go: ApiSchemas; ts: ApiSchemas };
  info: { title: string; version: string };
} & NextOptions;

type Json = Record<string, unknown>;

/**
 * Describes all operations. The document does not depend on the order of the routes, and everything in it is
 * sorted. `warnings` are sentences about what it cannot describe.
 */
export function buildDocument({ routes, schemas, info, basePath, trailingSlash }: DocumentOptions): {
  document: OpenApiDocument;
  warnings: string[];
} {
  const names = nameSchemas(schemas);
  const warnings = [...schemas.go.warnings, ...schemas.ts.warnings];
  const paths = new Map<string, Map<string, Json>>();
  /** The first path for every pattern of a URL, without the names of its parameters. */
  const patterns = new Map<string, string>();

  const all = routes
    .map((route) => ({ id: [...route.namespace, route.name].join("."), route, catchAll: route.params.find((param) => param.catchAll) }))
    // Those with a catch-all come last, because Next.js also prefers the others.
    .sort((a, b) => Number(!!a.catchAll) - Number(!!b.catchAll) || compare(a.id, b.id));
  for (const { id, route, catchAll } of all) {
    const source = route.go ? "go" : "ts";
    const operation = schemas[source].operations.get(id);
    if (!operation) throw new Error(`next-bridge: the types of the operation "${id}" were not read.`);
    const refs = (schema: JsonSchema) => withRefs(schema, (key) => names.get(`${source} ${key}`)!);
    const common = { id, route, operation: mapSchemas(operation, refs) };

    const add = (withoutCatchAll: boolean) => {
      const path = pathOf(route, trailingSlash, withoutCatchAll);
      const pattern = path.replace(/\{[^{}]*\}/g, "{}");
      const first = patterns.get(pattern) ?? path;
      if (first !== path) {
        // For OpenAPI, "/{id}" and "/{slug}" are the same path. Next.js sends one segment to "[id]", and
        // generated clients encode the slashes between several, so they would never reach this operation.
        warnings.push(`${id} is not in the document as ${path}, because OpenAPI cannot tell it apart from ${first}`);
        return;
      }
      patterns.set(pattern, path);
      const methods = paths.get(path) ?? new Map<string, Json>();
      paths.set(path, methods);
      const suffix = catchAll?.catchAll === "optional" && !withoutCatchAll ? `.${catchAll.name}` : "";
      const params = withoutCatchAll ? route.params.filter((param) => param !== catchAll) : route.params;
      methods.set(route.method.toLowerCase(), describe({ ...common, id: id + suffix, params }));
    };
    if (catchAll?.catchAll === "optional") add(true);
    add(false);
  }

  const components: [string, JsonSchema][] = Object.entries(builtInSchemas);
  for (const source of ["go", "ts"] as const) {
    for (const [key, { schema }] of schemas[source].named) {
      const refs = withRefs(schema, (target) => names.get(`${source} ${target}`)!);
      components.push([names.get(`${source} ${key}`)!, refs]);
    }
  }
  return {
    document: {
      openapi: "3.1.0",
      "x-generated-by": generator,
      info,
      servers: [{ url: basePath || "/" }],
      paths: sorted([...paths].map(([path, methods]) => [path, sorted(methods)])),
      components: {
        schemas: sorted(components),
        responses: { Error: errorResponse(builtInErrors) },
      },
    },
    warnings,
  };
}

const sorted = <T>(entries: Iterable<[string, T]>): Record<string, T> =>
  Object.fromEntries([...entries].sort(([a], [b]) => compare(a, b)));

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

type OperationParts = { id: string; route: RouteIR; params: RouteParam[]; operation: OperationSchemas };

function describe({ id, route, params, operation }: OperationParts): Json {
  const { description, body } = operation;
  const [query, form] = [operation.query, operation.form].map((fields) => fieldsOf(route, fields)) as [SchemaField[], SchemaField[]];
  const parameters = [
    ...params.map((param) => pathParameter(param, operation.params)),
    ...query.map(({ name, schema, required, description }) => ({
      ...{ name, in: "query", required },
      ...(description && { description }),
      schema,
    })),
  ];
  return {
    operationId: id,
    // Without a tag, tools use one for all such operations.
    ...(route.namespace.length > 0 && { tags: [route.namespace.join(".")] }),
    ...(description && { description }),
    ...(parameters.length > 0 && { parameters }),
    ...(route.input === "form" && { requestBody: formBody(form) }),
    ...(body && { requestBody: { required: body.required, content: { "application/json": { schema: body.schema } } } }),
    responses: { ...successResponses(route, operation), default: errorResponseOf(operation) },
  };
}

/** Like the client, it encodes the names of folders. */
function pathOf(route: RouteIR, trailingSlash: boolean, withoutCatchAll: boolean): string {
  const segments = route.path
    .slice(1)
    .split("/")
    .flatMap((segment) => {
      const param = route.params.find(({ name, catchAll }) =>
        [catchAll ? `[...${name}]` : `[${name}]`, `[[...${name}]]`].includes(segment),
      );
      if (!param) return [encodeURIComponent(segment)];
      return param.catchAll && withoutCatchAll ? [] : [`{${param.name}}`];
    });
  const path = `/${segments.join("/")}`;
  // Next redirects "/a" to "/a/" then, but not a path that looks like a file.
  return trailingSlash && !/\.[^/{}]*$/.test(path) ? `${path}/` : path;
}

function pathParameter({ name, catchAll }: RouteParam, fields: SchemaField[]): Json {
  const field = fields.find((field) => field.name === name);
  // OpenAPI has no parameter for several segments.
  const note = catchAll && "One or more segments of the path, separated by slashes.";
  const text = [field?.description, note].filter(Boolean).join("\n\n");
  return {
    ...{ name, in: "path", required: true },
    ...(text && { description: text }),
    schema: catchAll || !field ? { type: "string" } : field.schema,
  };
}

function formBody(fields: SchemaField[]): Json {
  const required = fields.filter((field) => field.required).map((field) => field.name);
  const properties = fields.map(({ name, schema, description }): [string, JsonSchema] => [
    name,
    description ? { ...schema, description } : schema,
  ]);
  const schema = {
    type: "object",
    properties: Object.fromEntries(properties),
    ...(required.length > 0 && { required }),
  };
  // Without a body, the server reads an empty form.
  return { required: required.length > 0, content: { "multipart/form-data": { schema } } };
}

/**
 * The fields of a query or form, sorted. An empty list has no key there. The server also takes a missing one as
 * empty in TypeScript, but only the Go reader knows that.
 */
function fieldsOf({ ts }: RouteIR, fields: SchemaField[]): SchemaField[] {
  const isList = ({ name, schema }: SchemaField) =>
    ts?.arrays === "unknown" ? acceptsList(schema) : ts?.arrays?.includes(name);
  return fields
    .map((field) => ({ ...field, required: field.required && !isList(field) }))
    .sort((a, b) => compare(a.name, b.name));
}

const acceptsList = ({ type, anyOf = [] }: JsonSchema): boolean =>
  [type].flat().includes("array") || (anyOf as JsonSchema[]).some(acceptsList);

/** "2XX", because the handler chooses the status. */
function successResponses({ kind }: RouteIR, { output, outputOptional }: OperationSchemas): Json {
  const success = (description: string, type: string, schema: JsonSchema) => ({
    "2XX": { description, content: { [type]: { schema } } },
  });
  if (kind === "file") {
    return success("A file. The handler chooses its content type.", "application/octet-stream", { type: "string", format: "binary" });
  }
  if (kind === "stream") return success(streamDescription, "text/event-stream", output ?? {});
  const empty = { "204": { description: "There is no content." } };
  if (!output) return empty;
  return { ...success("The result.", "application/json", output), ...(outputOptional && empty) };
}

const streamDescription =
  "Server-sent events. The data of every event is JSON in one line. The schema describes the data of one event " +
  "called `data`. The last event is called `done`, or `error` with the same data as the body of an error response. " +
  "If the connection ends without one of them, the stream is not complete.";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

const errorSchema = (code: JsonSchema, data?: JsonSchema): JsonSchema => ({
  type: "object",
  properties: { code: { type: "string", ...code }, ...(data && { data }), message: { type: "string" } },
  required: ["code", ...(data ? ["data"] : []), "message"],
});

/** What every operation can send, as in src/server/errors.ts and in the Go SDK. */
const builtInSchemas: Record<string, JsonSchema> = {
  BuiltInError: errorSchema({
    enum: [
      "BAD_REQUEST",
      "CONFLICT",
      "CROSS_ORIGIN_REQUEST",
      "FORBIDDEN",
      "INTERNAL_SERVER_ERROR",
      "NOT_FOUND",
      "PAYLOAD_TOO_LARGE",
      "TOO_MANY_REQUESTS",
      "UNAUTHORIZED",
      "UNSUPPORTED_MEDIA_TYPE",
    ],
  }),
  ValidationError: errorSchema(
    { const: "VALIDATION_ERROR" },
    {
      type: "object",
      properties: {
        issues: {
          type: "array",
          items: {
            type: "object",
            properties: {
              message: { type: "string" },
              path: { type: "string", description: "Where the problem is, such as `body.items.0.name`." },
            },
            required: ["message", "path"],
          },
        },
      },
      required: ["issues"],
    },
  ),
};

const refTo = (name: string): JsonSchema => ({ $ref: `#/components/schemas/${name}` });

const builtInErrors = Object.keys(builtInSchemas).map(refTo);

const errorResponse = (errors: JsonSchema[]): Json => ({
  description: "The request failed. The `code` tells why.",
  content: { "application/json": { schema: { anyOf: errors } } },
});

function errorResponseOf({ errors }: OperationSchemas): Json {
  if (errors.length === 0) return { $ref: "#/components/responses/Error" };
  // In Go, two errors can have the same code and different statuses.
  const schemas = new Map(
    errors.map(({ code, data }): [string, JsonSchema] => {
      const schema = errorSchema({ const: code }, data);
      return [`${code}\0${JSON.stringify(schema)}`, schema];
    }),
  );
  return errorResponse([...builtInErrors, ...Object.values(sorted(schemas))]);
}

// ---------------------------------------------------------------------------
// Named schemas
// ---------------------------------------------------------------------------

/** The names in `components.schemas`, by "go " or "ts " and the key of the schema. */
function nameSchemas(schemas: DocumentOptions["schemas"]): Map<string, string> {
  const entries = new Map<string, NameEntry>();
  for (const source of ["go", "ts"] as const) {
    const named = [...schemas[source].named].sort(([a], [b]) => compare(a, b));
    for (const [key, { name, folder, direction }] of named) {
      // Both versions of a type for requests and responses get the same name.
      const suffix = direction ? ` (${direction})` : "";
      const id = `${source} ${key.endsWith(suffix) ? key.slice(0, key.length - suffix.length) : key}`;
      const entry = entries.get(id) ?? { base: identifier(name) || "Type", folders: folder.split("/").map(identifier), versions: [] };
      entry.versions.push({ key: `${source} ${key}`, suffix: direction === "request" ? "Input" : "" });
      entries.set(id, entry);
    }
  }
  return assignNames([...entries.values()], Object.keys(builtInSchemas));
}

/** OpenAPI only allows ASCII letters and digits, ".", "-", and "_" in the name of a schema. */
const identifier = (text: string): string =>
  pascalCase(text.normalize("NFKD").replace(/\p{M}/gu, "")).replace(/\W/gu, "_");

function mapSchemas(operation: OperationSchemas, map: (schema: JsonSchema) => JsonSchema): OperationSchemas {
  const fields = (list: SchemaField[]) => list.map((field) => ({ ...field, schema: map(field.schema) }));
  const { params, query, form, body, output, errors } = operation;
  return {
    ...operation,
    ...{ params: fields(params), query: fields(query), form: fields(form) },
    ...(body && { body: { ...body, schema: map(body.schema) } }),
    ...(output && { output: map(output) }),
    errors: errors.map(({ code, data }) => ({ code, ...(data && { data: map(data) }) })),
  };
}

/** Copies a schema, with the final targets of its references. The readers share schemas between operations. */
function withRefs(schema: JsonSchema, nameOf: (key: string) => string): JsonSchema {
  const copy = (value: unknown) => withRefs(value as JsonSchema, nameOf);
  // Only at the places of schemas, because a property can also be called "$ref".
  return Object.fromEntries(
    Object.entries(schema).map(([keyword, value]) => {
      switch (keyword) {
        case "$ref":
          return [keyword, refTo(nameOf(value as string)).$ref];
        case "items":
        case "additionalProperties":
        case "not":
          return [keyword, copy(value)];
        case "anyOf":
        case "prefixItems":
          return [keyword, (value as unknown[]).map(copy)];
        case "properties":
          return [keyword, Object.fromEntries(Object.entries(value as object).map(([name, item]) => [name, copy(item)]))];
        default:
          return [keyword, value];
      }
    }),
  );
}
