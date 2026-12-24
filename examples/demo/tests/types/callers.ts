// Checked by `tsc` only.
import { api as browser } from "../../lib/api.client";
import { api as server } from "../../lib/api.server";
import type { CallOptions, Client, FileDownload, InferError, InferInput, InferOutput } from "next-go-bridge/client";
import type { InferInput as ServerInferInput } from "next-go-bridge/client/server";
import type { Api } from "../../.next-bridge/generated/types";
import type { Operations } from "../../lib/calls";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assert = <T extends true>(_value?: T) => {};

// Every operation in Go has a twin in TypeScript with a compatible type, for both clients.
export const swapped: Operations[] = [browser.go, browser.ts, server.go, server.ts];
export const swappedBack: Client<Api["ts"], CallOptions>[] = [browser.go, browser.ts, server.go, server.ts];
// Only the browser client has validators.
export const validating: (typeof browser.go)[] = [browser.go, browser.ts];
export const validatingBack: (typeof browser.ts)[] = [browser.go, browser.ts];

type Input<T extends (...args: any) => unknown> = NonNullable<Parameters<T>[0]>;
type Output<T extends (...args: any) => unknown> = Awaited<ReturnType<T>>;

// `z.coerce.number<number>()`: the caller passes a number, although the handler gets a string.
assert<Equal<Input<typeof browser.ts.posts.list>["limit"], number | undefined>>();
assert<Equal<Input<typeof browser.go.posts.list>["limit"], number | undefined>>();
assert<Equal<Input<typeof browser.ts.lab.query.search>["strict"], boolean | undefined>>();
assert<Equal<Input<typeof browser.ts.posts.list>["tags"], string[] | undefined>>();
// A Date in the result of a handler is a string for the caller.
assert<Equal<Output<typeof browser.ts.posts.getById>["createdAt"], string>>();
assert<Equal<Output<typeof browser.go.posts.getById>["createdAt"], string>>();
assert<Equal<Output<typeof browser.ts.posts.getById>["editedAt"], string | undefined>>();
assert<Equal<Output<typeof browser.go.posts.getById>["editedAt"], string | undefined>>();
assert<Equal<Output<typeof browser.ts.posts.remove>, undefined>>();
assert<Equal<Output<typeof browser.go.posts.remove>, undefined>>();

// Both accept a Blob. In TypeScript, that follows from the schema.
assert<Equal<Input<typeof browser.ts.lab.upload.send>["file"], File | Blob>>();
assert<Equal<Input<typeof browser.go.lab.upload.send>["file"], File | Blob>>();
assert<Equal<Input<typeof browser.ts.lab.upload.send>["photos"], (File | Blob)[] | undefined>>();
assert<Equal<Input<typeof browser.go.lab.upload.send>["photos"], (File | Blob)[] | undefined>>();
assert<Equal<Output<typeof browser.ts.lab.upload.send>["extra"], Output<typeof browser.go.lab.upload.send>["extra"]>>();
assert<Equal<Output<typeof browser.ts.lab.download.open>, FileDownload>>();
assert<Equal<Output<typeof browser.go.lab.download.open>, FileDownload>>();

type Chunk<T extends { stream: (...args: any) => AsyncIterable<unknown> }> =
  ReturnType<T["stream"]> extends AsyncIterable<infer C> ? C : never;
assert<Equal<Chunk<typeof browser.ts.chat.send>, { index: number; text: string }>>();
assert<Equal<Chunk<typeof browser.go.chat.send>, { index: number; text: string }>>();
assert<Equal<Chunk<typeof server.ts.lab.events.play>["note"], string | null>>();
assert<Equal<Chunk<typeof server.go.lab.events.play>["note"], string | null>>();

// The helper types give the same for both runtimes and both clients.
assert<Equal<InferInput<typeof browser.ts.posts.getById>, { id: string }>>();
assert<Equal<InferInput<typeof browser.go.posts.getById>, { id: string }>>();
assert<Equal<ServerInferInput<typeof server.go.posts.getById>, { id: string }>>();
assert<Equal<InferInput<typeof browser.ts.session.logout>, undefined>>();
assert<Equal<InferInput<typeof browser.go.session.logout>, undefined>>();
assert<Equal<InferInput<typeof browser.ts.lab.upload.send>["file"], File | Blob>>();
assert<Equal<InferInput<typeof browser.go.lab.upload.send>["file"], File | Blob>>();
assert<Equal<InferOutput<typeof browser.ts.posts.getById>, Output<typeof browser.ts.posts.getById>>>();
assert<Equal<InferOutput<typeof browser.go.posts.getById>, Output<typeof browser.go.posts.getById>>>();
assert<Equal<InferOutput<typeof browser.ts.chat.send>, Chunk<typeof browser.ts.chat.send>>>();
assert<Equal<InferOutput<typeof browser.go.chat.send>, Chunk<typeof browser.go.chat.send>>>();
assert<Equal<InferOutput<typeof browser.go.lab.download.open>, FileDownload>>();
assert<Equal<Extract<InferError<typeof browser.ts.chat.send>, { code: "CONTENT_FILTERED" }>["data"], { word: string }>>();
assert<Equal<Extract<InferError<typeof browser.go.chat.send>, { code: "CONTENT_FILTERED" }>["data"], { word: string }>>();

export function mistakes(error: unknown, file: File, list: FileList) {
  for (const api of [browser.go, browser.ts]) {
    // @ts-expect-error a number, not a string
    api.posts.list({ limit: "1" });
    // @ts-expect-error `tags` is required
    api.posts.create({ body: { title: "abc", status: "draft" } });
    // @ts-expect-error not a status
    api.posts.create({ body: { title: "abc", status: "deleted", tags: [] } });
    // @ts-expect-error a catch-all is an array
    api.files.read({ path: "a" });
    // @ts-expect-error `tags` is required
    api.posts.create.validate({ body: { title: "abc", status: "draft" } });
    // @ts-expect-error no input
    api.session.logout.validate;
    // @ts-expect-error an error of another operation
    api.posts.getById.isError(error, "VERSION_CONFLICT");
    // @ts-expect-error a stream has no other way to be called
    api.chat.send({ body: { prompt: "a" } });
    // @ts-expect-error `prompt` is required
    api.chat.send.stream({ body: {} });
    // @ts-expect-error a text, not a file
    api.lab.upload.send({ title: "a", tags: [], file: "a.txt" });
    // @ts-expect-error `file` is required
    api.lab.upload.send({ title: "a", tags: [] });
    // @ts-expect-error a file, not a text
    api.lab.upload.send({ title: file, tags: [], file });
    // @ts-expect-error an array of files
    api.lab.upload.send({ title: "a", tags: [], file, photos: file });
    // @ts-expect-error a FileList is not an array
    api.lab.upload.send({ title: "a", tags: [], file, photos: list });
    // @ts-expect-error fields of a form are not in `body`
    api.lab.upload.send({ body: { title: "a", tags: [], file } });
    // @ts-expect-error a file has no withMeta
    api.lab.download.open.withMeta("whole");
    // @ts-expect-error only a GET operation has a URL
    api.lab.upload.send.url({ title: "a", tags: [], file });
  }
  // @ts-expect-error the server client has no validators
  server.go.posts.create.validate;
  if (browser.go.posts.update.isError(error, "VERSION_CONFLICT")) assert<Equal<typeof error.data, { current: number }>>();
  if (browser.go.chat.send.isError(error, "CONTENT_FILTERED")) assert<Equal<typeof error.data, { word: string }>>();
  if (browser.ts.chat.send.isError(error, "CONTENT_FILTERED")) assert<Equal<typeof error.data, { word: string }>>();
  if (browser.ts.posts.update.isError(error, "VERSION_CONFLICT")) assert<Equal<typeof error.data, { current: number }>>();
}
