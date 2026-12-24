/** JSON Schema 2020-12, as in OpenAPI 3.1. */
export type JsonSchema = { [keyword: string]: unknown };

/** One path parameter, or one field of a query or a form. */
export type SchemaField = { name: string; schema: JsonSchema; required: boolean; description?: string };

/** What an operation receives and sends. */
export type OperationSchemas = {
  description?: string;
  params: SchemaField[];
  query: SchemaField[];
  form: SchemaField[];
  body?: { schema: JsonSchema; required: boolean };
  /** One chunk for a stream. `undefined` if there is no content, and for a file. */
  output?: JsonSchema;
  /** The handler can also return nothing, which is sent as 204. Only with `output`, and not for a stream. */
  outputOptional?: true;
  /** `data` is `undefined` if the error has none. */
  errors: { code: string; data?: JsonSchema }[];
};

/** A type with a name of its own. */
export type NamedSchema = {
  /** The name in the source. */
  name: string;
  /** The folder of its file relative to the app, or its package in Go. Tells types with the same name apart. */
  folder: string;
  /** Only for a type that differs between requests and responses. */
  direction?: "request" | "response";
  schema: JsonSchema;
};

/** All operations of one language. */
export type ApiSchemas = {
  /** By operation id, such as `posts.create`. */
  operations: Map<string, OperationSchemas>;
  /** By a key that is unique in this language. A schema refers to one with `{ $ref: key }`, without a prefix. */
  named: Map<string, NamedSchema>;
  /** Values that have no JSON Schema, and became `{}`. */
  warnings: string[];
};
