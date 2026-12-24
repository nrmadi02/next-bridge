// Checked by `pnpm typecheck`. The marker with the raw result, which `next-go-bridge openapi` reads, must not
// change what a caller sees.
import { z } from "zod";
import type { TypesOf } from "../../src/codegen/ir";
import { defineFile, defineHandler, defineStream } from "../../src/server/index";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assert = <T extends true>(_value?: T) => {};

type RawOf<H> = H extends { readonly __result?: { raw: infer Raw } } ? Raw : "no marker";

interface Tree {
  at: Date;
  children: Tree[];
}
declare function load(): Promise<Tree>;

const _json = defineHandler({
  body: z.object({ name: z.string() }),
  handler: async function get() {
    return load();
  },
});
assert<Equal<RawOf<typeof _json>, Tree>>();
assert<Equal<TypesOf<typeof _json>["body"], { name: string }>>();
assert<Equal<TypesOf<typeof _json>["output"]["children"][number]["at"], string>>();

const _sync = defineHandler({
  handler: function get() {
    return new Date();
  },
});
assert<Equal<RawOf<typeof _sync>, Date>>();
assert<Equal<TypesOf<typeof _sync>["output"], string>>();

const _stream = defineStream({
  handler: async function* watch() {
    yield load();
    yield new Date();
  },
});
assert<Equal<RawOf<typeof _stream>, Tree | Date>>();

const _file = defineFile({
  handler: function download() {
    return { body: "" };
  },
});
assert<Equal<TypesOf<typeof _file>["output"], Blob>>();
assert<Equal<RawOf<typeof _file>, Blob>>();
