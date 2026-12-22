// Checked by `pnpm typecheck`. Verifies the type-level contract at the end of ir.ts.
import type { HandlerTypes, Manifest, Operation, TypedHandler, TypesOf } from "../../src/codegen/ir";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assert = <T extends true>(_value?: T) => {};

type GetById = {
  params: { id: string };
  query: {};
  form: {};
  body: undefined;
  output: { title: string };
  errors: { LOCKED: undefined };
};

type Handler = ((request: Request) => Promise<Response>) & TypedHandler<GetById>;
assert<Equal<TypesOf<Handler>, GetById>>();

interface Api {
  post: { getById: Operation<"json", "GET", TypesOf<Handler>> };
}
type ApiOf<M> = M extends Manifest<infer A> ? A : never;
assert<Equal<ApiOf<Manifest<Api>>["post"]["getById"]["types"]["params"], { id: string }>>();

// @ts-expect-error "output" and "errors" are required
type Incomplete = TypedHandler<{ params: {}; query: {}; form: {}; body: undefined }>;

export type { HandlerTypes, Incomplete };
