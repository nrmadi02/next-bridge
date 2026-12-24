import { createReadStream } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { beforeAll, describe, expect, test } from "vitest";
import { folder, type Json, readDocument } from "./document";
import { Checker, type Exchange, summary } from "./exchanges";

// Runs after all other tests, and compares everything that their servers received and sent with the document:
// every response, and every request that a server accepted.

const MODES = ["dev", "prod", "cached"];

/** What the server accepts although the document does not allow it. The key is the start of the problem. */
const EXCEPTIONS: Record<string, string> = {
  "ts.lab.query.search: request parameter from: type": "z.coerce.number() reads an empty text as 0. No client sends one for a number.",
};

/** The guards of these operations are broken on purpose, so no handler ever runs. */
const UNUSED = ["go", "ts"].flatMap((runtime) =>
  ["withFalse", "withNil"].flatMap((name) => ["204", "request"].map((part) => `${runtime}.lab.guard.empty.${name} ${part}`)),
);

const document = readDocument();
const checker = new Checker(document);
/** A few of every kind, for the tests with a wrong document. */
const samples: Exchange[] = [];

beforeAll(async () => {
  const kinds = new Map<string, number>();
  for (const mode of MODES) {
    const file = join(folder, `test-cases-${mode}/exchanges.jsonl`);
    for await (const line of createInterface({ input: createReadStream(file) })) {
      const exchange: Exchange = JSON.parse(line);
      checker.add(exchange);
      const { request, response } = exchange;
      const kind = `${checker.find(request)?.id} ${response.status} ${response.body.size}`;
      const count = kinds.get(kind) ?? 0;
      kinds.set(kind, count + 1);
      if (count < 5 && line.length < 100_000) samples.push(exchange);
    }
  }
}, 120_000);

const isException = ({ about }: { about: string }) => Object.hasOwn(EXCEPTIONS, about);

test("all requests and responses fit the document", () => {
  for (const [runtime, counts] of Object.entries(checker.counts)) console.log(`openapi: ${runtime}: ${JSON.stringify(counts)}`);
  console.log(`openapi: ${checker.cut} requests were too long to check all of their form`);
  expect(summary(checker.problems.filter((problem) => !isException(problem)))).toEqual([]);
});

test("no exception is unnecessary", () => {
  const found = new Set(checker.problems.map(({ about }) => about));
  expect(Object.keys(EXCEPTIONS).filter((about) => !found.has(about))).toEqual([]);
});

test("every request to /api belongs to an operation", () => {
  expect([...checker.unknown]).toEqual([]);
});

test("every operation, status, stream, and error of an operation is used", () => {
  expect(checker.unused).toEqual(UNUSED);
});

// ---------------------------------------------------------------------------
// Whether the check finds anything
// ---------------------------------------------------------------------------

type Change = (operation: (id: string) => Json, document: Json) => void;

const json = (response: Json): Json => response.content["application/json"].schema;
/** The schema itself, so a change does not also reach the other operations. */
const inline = (document: Json, holder: Json, key: string): Json =>
  (holder[key] = structuredClone(holder[key].$ref ? document.components.schemas[holder[key].$ref.split("/").at(-1)] : holder[key]));
const media = (value: Json, type: string): Json => value.content[type];
const parameter = (operation: Json, name: string): Json => operation.parameters.find((item: Json) => item.name === name);
const ownErrors = (operation: Json): Json[] => json(operation.responses.default).anyOf.filter(({ properties }: Json) => properties);

/** `finds` is a part of the problem that has to be found. */
const changes: { name: string; finds: string; change: (runtime: string) => Change }[] = [
  {
    name: "another type in a result",
    finds: "posts.getById: response",
    change: (runtime) => (operation, document) => {
      inline(document, media(operation(`${runtime}.posts.getById`).responses["2XX"], "application/json"), "schema").properties.version = { type: "string" };
    },
  },
  {
    name: "a missing property in a result",
    finds: "posts.getById: response",
    change: (runtime) => (operation, document) => {
      const schema = inline(document, media(operation(`${runtime}.posts.getById`).responses["2XX"], "application/json"), "schema");
      delete schema.properties.locked;
      schema.required = schema.required.filter((name: string) => name !== "locked");
    },
  },
  {
    name: "another format in a result",
    finds: "posts.getById: response",
    change: (runtime) => (operation, document) => {
      inline(document, media(operation(`${runtime}.posts.getById`).responses["2XX"], "application/json"), "schema").properties.title = { type: "string", format: "date-time" };
    },
  },
  {
    name: "200 instead of 2XX",
    finds: "posts.create: the status 201",
    change: (runtime) => (operation) => {
      const { responses } = operation(`${runtime}.posts.create`);
      responses["200"] = responses["2XX"];
      delete responses["2XX"];
    },
  },
  {
    name: "a content where there is none",
    finds: "posts.remove: response 204",
    change: (runtime) => (operation) => {
      operation(`${runtime}.posts.remove`).responses["204"].content = { "application/json": { schema: {} } };
    },
  },
  {
    name: "no content where there is one",
    finds: "lab.reply.send: response 2XX has a body",
    change: (runtime) => (operation) => {
      delete operation(`${runtime}.lab.reply.send`).responses["2XX"].content;
    },
  },
  {
    name: "another content type",
    finds: "posts.list: response 2XX has the content type",
    change: (runtime) => (operation) => {
      const response = operation(`${runtime}.posts.list`).responses["2XX"];
      response.content = { "text/plain": media(response, "application/json") };
    },
  },
  {
    name: "a missing error",
    finds: "posts.update: response responses default",
    change: (runtime) => (operation) => {
      const schema = json(operation(`${runtime}.posts.update`).responses.default);
      schema.anyOf = schema.anyOf.filter((error: Json) => error.properties?.code.const !== "VERSION_CONFLICT");
    },
  },
  {
    name: "other data of an error",
    finds: "posts.update: response responses default",
    change: (runtime) => (operation) => {
      const error = ownErrors(operation(`${runtime}.posts.update`)).find(({ properties }) => properties.code.const === "VERSION_CONFLICT")!;
      error.properties.data = { type: "object", properties: { current: { type: "string" } }, required: ["current"] };
    },
  },
  {
    name: "a missing error of the SDK",
    finds: "posts.getById: response responses default",
    change: () => (_operation, document) => {
      const { code } = document.components.schemas.BuiltInError.properties;
      code.enum = code.enum.filter((value: string) => value !== "NOT_FOUND");
    },
  },
  {
    name: "another type in a chunk",
    finds: "chat.send: response",
    change: (runtime) => (operation, document) => {
      inline(document, media(operation(`${runtime}.chat.send`).responses["2XX"], "text/event-stream"), "schema").properties.text = { type: "number" };
    },
  },
  {
    name: "a missing error in a stream",
    finds: "lab.events.play: response responses default",
    change: (runtime) => (operation) => {
      const schema = json(operation(`${runtime}.lab.events.play`).responses.default);
      schema.anyOf = schema.anyOf.filter((error: Json) => error.properties?.code.const !== "TEAPOT");
    },
  },
  {
    name: "a stricter path",
    finds: "posts.getById: request parameter id",
    change: (runtime) => (operation) => {
      parameter(operation(`${runtime}.posts.getById`), "id").schema = { type: "integer" };
    },
  },
  {
    name: "a stricter query",
    finds: "posts.list: request parameter status",
    change: (runtime) => (operation) => {
      parameter(operation(`${runtime}.posts.list`), "status").schema = { enum: ["archived"] };
    },
  },
  {
    name: "a query that is required",
    finds: "posts.list: request without the query limit",
    change: (runtime) => (operation) => {
      parameter(operation(`${runtime}.posts.list`), "limit").required = true;
    },
  },
  {
    name: "a stricter body",
    finds: "posts.create: request requestBody",
    change: (runtime) => (operation, document) => {
      inline(document, media(operation(`${runtime}.posts.create`).requestBody, "application/json"), "schema").properties.title = { type: "string", minLength: 50 };
    },
  },
  {
    name: "a body that is required",
    finds: "lab.echo.sendOptional: request without a body",
    change: (runtime) => (operation) => {
      operation(`${runtime}.lab.echo.sendOptional`).requestBody.required = true;
    },
  },
  {
    name: "a file that is required",
    finds: "lab.upload.send: request requestBody content multipart/form-data",
    change: (runtime) => (operation) => {
      const { schema } = media(operation(`${runtime}.lab.upload.send`).requestBody, "multipart/form-data");
      schema.required = [...schema.required, "extra"];
    },
  },
];

const problemsWith = (change: (document: Json) => void): string[] => {
  const changed = structuredClone(document);
  change(changed);
  const checker = new Checker(changed);
  for (const exchange of samples) checker.add(exchange);
  return [...checker.problems.filter((problem) => !isException(problem)).map(({ about }) => about), ...[...checker.unknown].map((request) => `unknown: ${request}`)];
};

describe.each(["go", "ts"])("the check finds a wrong document, %s", (runtime) => {
  test.each(changes)("$name", ({ finds, change }) => {
    const problems = problemsWith((document) => {
      const operations = Object.values<Json>(document.paths).flatMap((methods) => Object.values<Json>(methods));
      change(runtime)((id) => operations.find(({ operationId }) => operationId === id)!, document);
    });
    expect(problems.filter((problem) => problem.startsWith(`${runtime}.${finds}`))).not.toEqual([]);
    // Nothing else, except for a change of the shared errors.
    const others = problems.filter((problem) => !problem.startsWith(`${runtime}.`) && !problem.includes(": response responses default"));
    expect(others).toEqual([]);
  });

  test("a missing operation", () => {
    expect(problemsWith((document) => void delete document.paths[`/api/${runtime}/session`])).toContain(`unknown: GET /api/${runtime}/session 200`);
  });
});
