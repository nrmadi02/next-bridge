// The same shape as the generated types.d.ts: operations refer to the route files through
// `typeof import(...)`, and handlers call each other through the client.
import type { Operation, TypesOf } from "../../../src/codegen/ir";

interface Api {
  a: { explicit: Operation<"json", "GET", TypesOf<typeof import("./explicit-a").GET>> };
  b: { inferred: Operation<"json", "GET", TypesOf<typeof import("./explicit-b").GET>> };
}

type Client<T> = {
  [K in keyof T]: T[K] extends Operation<infer _K, infer _M, infer H> ? () => Promise<H["output"]> : Client<T[K]>;
};

export declare const api: Client<Api>;
