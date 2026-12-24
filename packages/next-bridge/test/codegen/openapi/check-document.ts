import type { OpenApiDocument } from "../../../src/codegen/openapi/document";

type Json = Record<string, any>;

/** What each keyword contains. Any other keyword is a problem. */
const keywords: Record<string, "schema" | "list" | "map" | "value"> = {
  ...{ items: "schema", additionalProperties: "schema", not: "schema", anyOf: "list", prefixItems: "list", properties: "map" },
  ...{ $ref: "value", type: "value", enum: "value", const: "value", format: "value", description: "value", required: "value" },
  ...{ minimum: "value", maximum: "value", exclusiveMinimum: "value", exclusiveMaximum: "value", contentEncoding: "value" },
  ...{ minLength: "value", maxLength: "value", minItems: "value", maxItems: "value", minProperties: "value", maxProperties: "value" },
};

/** Looks for the mistakes that this package could make. It does not replace a validator for all of OpenAPI. */
export function problemsOf(document: OpenApiDocument): string[] {
  const { paths, components } = document as Json;
  const problems: string[] = [];
  const unique = (what: string, values: string[]) => {
    for (const value of values) if (values.indexOf(value) !== values.lastIndexOf(value)) problems.push(`${what} "${value}" is not unique`);
  };
  const used = new Set<string>();

  const checkSchema = (schema: Json, where: string): void => {
    for (const [keyword, value] of Object.entries(schema)) {
      const inner = Object.hasOwn(keywords, keyword) ? keywords[keyword] : undefined;
      if (!inner) problems.push(`${where} has the unknown keyword ${keyword}`);
      if (inner === "schema") checkSchema(value, `${where}/${keyword}`);
      if (inner === "list" || inner === "map") {
        for (const [key, item] of Object.entries<Json>(value)) checkSchema(item, `${where}/${keyword}/${key}`);
      }
    }
    if (Object.hasOwn(schema, "$ref")) {
      const name = /^#\/components\/schemas\/([\w.-]+)$/.exec(schema.$ref)?.[1];
      if (!name || !Object.hasOwn(components.schemas, name)) problems.push(`${where} refers to ${schema.$ref}`);
      else used.add(name);
    }
    for (const name of schema.required ?? []) {
      if (!Object.hasOwn(schema.properties ?? {}, name)) problems.push(`${where} requires the unknown property ${name}`);
    }
  };
  const checkContent = ({ content = {} }: Json, where: string) => {
    for (const [type, { schema }] of Object.entries<Json>(content)) checkSchema(schema, `${where} ${type}`);
  };

  const operations: Json[] = [];
  for (const [path, methods] of Object.entries<Json>(paths)) {
    if (!path.startsWith("/")) problems.push(`${path} is not a path`);
    for (const [method, operation] of Object.entries<Json>(methods)) {
      const where = `${method} ${path}`;
      operations.push(operation);
      const parameters: Json[] = operation.parameters ?? [];
      unique(`${where}: parameter`, parameters.map((parameter) => `${parameter.in} ${parameter.name}`));
      const names = parameters.filter((parameter) => parameter.in === "path").map(({ name }) => name);
      const expected = [...path.matchAll(/\{([^{}]*)\}/g)].map(([, name]) => name);
      if (String(names) !== String(expected)) problems.push(`${where} has the path parameters ${names}`);
      for (const { name, schema, required, in: source } of parameters) {
        if (source === "path" && required !== true) problems.push(`${where}: ${name} is not required`);
        checkSchema(schema, `${where} ${name}`);
      }
      if (operation.requestBody) checkContent(operation.requestBody, `${where} body`);
      if (!operation.responses.default) problems.push(`${where} has no errors`);
      for (const [status, response] of Object.entries<Json>(operation.responses)) {
        if (!/^(default|[1-5](\d\d|XX))$/.test(status)) problems.push(`${where} has the status ${status}`);
        if (response.$ref) {
          if (response.$ref !== "#/components/responses/Error") problems.push(`${where} refers to ${response.$ref}`);
        } else if (!response.description) problems.push(`${where} ${status} has no description`);
        checkContent(response, `${where} ${status}`);
      }
    }
  }
  unique("operationId", operations.map(({ operationId }) => operationId));
  unique("path", Object.keys(paths).map((path) => path.replace(/\{[^{}]*\}/g, "{}")));
  for (const [name, response] of Object.entries<Json>(components.responses)) checkContent(response, name);
  for (const [name, schema] of Object.entries<Json>(components.schemas)) {
    if (!/^[\w.-]+$/.test(name)) problems.push(`"${name}" is not a valid name`);
    checkSchema(schema, name);
  }
  for (const name of Object.keys(components.schemas)) if (!used.has(name)) problems.push(`${name} is not used`);
  return problems;
}
