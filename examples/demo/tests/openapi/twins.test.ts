import { expect, test } from "vitest";
import { type Json, readDocument, resolveRef } from "./document";

// The routes in app/api/go and app/api/ts are the same API, so the document has to describe them in the same way.
// Known differences, which are left out here: only Go has rules for values and formats, a number of Go can be an
// "integer", and the descriptions come from the comments of each language.

const document = readDocument();
const RULES = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties"];
const IGNORED = new Set([...RULES, "format", "contentEncoding", "description"]);

/** A schema without the known differences and without references. `parents` are the references around it. */
function normalSchema(schema: Json, parents: string[] = []): unknown {
  if (typeof schema.$ref === "string") {
    // The names of types can differ, so a recursive type is described by the distance to itself.
    const distance = parents.indexOf(schema.$ref);
    return distance >= 0 ? { recursive: distance } : normalSchema(resolveRef(document, schema), [schema.$ref, ...parents]);
  }
  const inner = (value: Json) => normalSchema(value, parents);
  const entries = Object.entries(schema).flatMap(([keyword, value]): [string, unknown][] => {
    if (IGNORED.has(keyword)) return [];
    if (keyword === "type") return [[keyword, [value].flat().map((type) => (type === "integer" ? "number" : type)).sort()]];
    if (keyword === "properties") return [[keyword, Object.fromEntries(Object.entries<Json>(value).map(([name, item]) => [name, inner(item)]))]];
    if (keyword === "anyOf") return [[keyword, value.map(inner).sort(byText)]];
    if (keyword === "prefixItems") return [[keyword, value.map(inner)]];
    if (["items", "additionalProperties", "not"].includes(keyword) && typeof value === "object") return [[keyword, inner(value)]];
    if (keyword === "enum" || keyword === "required") return [[keyword, [...value].sort()]];
    return [[keyword, value]];
  });
  return Object.fromEntries(entries);
}

const byText = (a: unknown, b: unknown) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
const normalContent = ({ content = {} }: Json) =>
  Object.fromEntries(Object.entries<Json>(content).map(([type, { schema }]) => [type, normalSchema(schema)]));

function normalOperation({ operationId, tags, parameters = [], requestBody, responses, ...others }: Json) {
  const withoutRuntime = (id: string) => id.replace(/^(go|ts)\./, "");
  delete others.description;
  return {
    ...others,
    ...{ operationId: withoutRuntime(operationId), tags: tags.map(withoutRuntime) },
    parameters: parameters.map(({ schema, description: _, ...parameter }: Json) => ({ ...parameter, schema: normalSchema(schema) })),
    requestBody: requestBody && { required: requestBody.required, content: normalContent(requestBody) },
    responses: Object.fromEntries(Object.entries<Json>(responses).map(([status, response]) => [status, normalContent(resolveRef(document, response))])),
  };
}

const pathsOf = (runtime: string) => Object.keys(document.paths).filter((path) => path.startsWith(`/api/${runtime}/`));
const twinOf = (path: string) => path.replace("/api/go/", "/api/ts/");
const operations = pathsOf("go").flatMap((path) => Object.keys(document.paths[path]).map((method) => ({ method, path })));

test("both languages have the same operations", () => {
  const list = (runtime: string) => pathsOf(runtime).map((path) => [twinOf(path), Object.keys(document.paths[path])]);
  expect(list("ts")).toEqual(list("go"));
  expect(operations.length).toBeGreaterThan(30);
});

test.each(operations)("$method $path is described as in TypeScript", ({ method, path }) => {
  expect(normalOperation(document.paths[path][method])).toEqual(normalOperation(document.paths[twinOf(path)][method]));
});
