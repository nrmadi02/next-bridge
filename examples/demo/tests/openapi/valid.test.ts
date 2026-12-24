import { validate } from "@readme/openapi-parser";
import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, test } from "vitest";
import { type Json, readDocument } from "./document";

// @readme/openapi-parser checks the document and its references, but not what is in a schema of OpenAPI 3.1.

const ajv = new Ajv2020({ strict: false });

function schemasOf(document: Json): [where: string, schema: Json][] {
  const content = (where: string, value: Json = {}) =>
    Object.entries<Json>(value.content ?? {}).map(([type, { schema }]): [string, Json] => [`${where} ${type}`, schema]);
  const operations = Object.values<Json>(document.paths).flatMap((methods) => Object.values<Json>(methods));
  return [
    ...Object.entries<Json>(document.components.schemas),
    ...Object.entries<Json>(document.components.responses).flatMap(([name, response]) => content(name, response)),
    ...operations.flatMap(({ operationId, parameters = [], requestBody, responses }) => [
      ...parameters.map(({ name, schema }: Json): [string, Json] => [`${operationId} ${name}`, schema]),
      ...content(`${operationId} body`, requestBody),
      ...Object.entries<Json>(responses).flatMap(([status, response]) => content(`${operationId} ${status}`, response)),
    ]),
  ];
}
const wrongSchemas = (document: Json) => schemasOf(document).filter(([, schema]) => !ajv.validateSchema(schema)).map(([where]) => where);

test("the document is valid", async () => {
  expect(wrongSchemas(readDocument())).toEqual([]);
  expect(schemasOf(readDocument()).length).toBeGreaterThan(150);
  // It resolves the references in the object that it gets.
  expect(await validate(readDocument() as never)).toMatchObject({ valid: true, warnings: [] });
});

test("a mistake is found", async () => {
  const document = readDocument();
  const { get } = document.paths["/api/go/posts"];
  get.responses["2XX"].content["application/json"].schema = { type: "text" };
  expect(wrongSchemas(document)).toEqual(["go.posts.list 2XX application/json"]);
  delete get.responses["2XX"].description;
  expect(await validate(document as never)).toMatchObject({ valid: false });
});
