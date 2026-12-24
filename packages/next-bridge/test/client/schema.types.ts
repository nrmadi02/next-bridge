// Checked by `pnpm typecheck`. Never executed.
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { createClient, type InferInput, type SchemaOptions, type ValidationIssue } from "../../src/client";
import { createServerClient } from "../../src/client/server";
import type { Manifest, Operation, Validators } from "../../src/codegen/ir";
import type { Types } from "./helpers";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assert = <T extends true>(_value?: T) => {};

interface Api {
  ping: Operation<"json", "GET", Types<{}>>;
  update: Operation<"json", "PATCH", Types<{ params: { id: string }; body: { title: string; status: "draft" | "live" } }>>;
  list: Operation<"json", "GET", Types<{ query: { page?: number } }>>;
  upload: Operation<"json", "POST", Types<{ form: { photo: File | Blob; album?: string } }>>;
  download: Operation<"file", "GET", Types<{ params: { id: string } }>>;
  ask: Operation<"stream", "POST", Types<{ body: { q: string } }>>;
}
declare const manifest: Manifest<Api>;
declare const validators: Validators;
const api = createClient(manifest, { validators });

/** What the resolver of React Hook Form asks for. */
declare function resolver<Input, Output>(schema: StandardSchemaV1<Input, Output>): (values: Input) => Output;
/** What TanStack Form asks for: the values decide the type, not the schema. */
declare function form<Values>(options: { defaultValues: Values; onChange: StandardSchemaV1<NoInfer<Values>, unknown> }): void;

export function schemas() {
  type Update = { id: string; body: { title: string; status: "draft" | "live" } };
  const schema = api.update.schema();
  assert<Equal<typeof schema, StandardSchemaV1<Update, Update>>>();
  assert<Equal<StandardSchemaV1.InferInput<typeof schema>, InferInput<typeof api.update>>>();
  assert<Equal<StandardSchemaV1.InferOutput<typeof schema>, InferInput<typeof api.update>>>();
  const same: StandardSchemaV1<Update, Update> = schema;
  const unknownOutput: StandardSchemaV1<Update, unknown> = schema;
  // @ts-expect-error not any
  const other: StandardSchemaV1<{ id: number }, unknown> = schema;

  const resolve = resolver(schema);
  assert<Equal<Parameters<typeof resolve>[0], Update>>();
  const output = resolve({ id: "1", body: { title: "x", status: "draft" } });
  assert<Equal<typeof output, Update>>();
  api.update(output);

  form({ defaultValues: { id: "1", body: { title: "", status: "draft" } } as InferInput<typeof api.update>, onChange: schema });
  // @ts-expect-error a field that the operation does not have
  form({ defaultValues: { id: 1 }, onChange: schema });

  assert<Equal<StandardSchemaV1.InferInput<ReturnType<typeof api.list.schema>>, { page?: number }>>();
  assert<Equal<StandardSchemaV1.InferInput<ReturnType<typeof api.upload.schema>>, { photo: File | Blob; album?: string }>>();
  assert<Equal<StandardSchemaV1.InferInput<ReturnType<typeof api.download.schema>>, { id: string }>>();
  assert<Equal<StandardSchemaV1.InferInput<ReturnType<typeof api.ask.schema>>, { body: { q: string } }>>();
  return [same, unknownOutput, other];
}

export function options() {
  api.update.schema({});
  api.update.schema({ message: undefined });
  api.update.schema({
    message: (issue) => {
      assert<Equal<typeof issue, ValidationIssue>>();
      return issue.path === "id" ? "x" : undefined;
    },
  });
  const shared: SchemaOptions = { message: ({ message }) => message };
  api.list.schema(shared);
  // @ts-expect-error the text must be a string
  api.update.schema({ message: () => 1 });

  // @ts-expect-error no input
  api.ping.schema;
  // @ts-expect-error no validators
  createClient(manifest).update.schema;
  // @ts-expect-error only in the browser
  createServerClient(manifest).update.schema;
}
