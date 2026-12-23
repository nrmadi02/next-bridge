// Checked by `pnpm typecheck`. Never executed.
import { BridgeError, type CallOptions, type Client, createClient, type FileDownload, type Result, type ValidationIssue } from "../../src/client";
import { createServerClient, type DirectRoutes, type FileDownload as ServerFileDownload } from "../../src/client/server";
import type { Manifest, Operation, Validators } from "../../src/codegen/ir";
import type { Types } from "./helpers";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assert = <T extends true>(_value?: T) => {};

type Post = { id: string; title: string };
interface Api {
  health: { ping: Operation<"json", "GET", Types<{ output: "ok" }>> };
  post: {
    getById: Operation<
      "json",
      "GET",
      Types<{
        params: { id: string };
        output: Post;
        errors: { LOCKED: undefined; NO_STOCK: { available: number } };
      }>
    >;
    preview: Operation<"json", "GET", Types<{ params: { id: number }; query: { draft?: boolean } }>>;
    search: Operation<"json", "GET", Types<{ params: { id: string }; query: { q: string } }>>;
    list: Operation<"json", "GET", Types<{ query: { page?: number; tags?: string[] } }>>;
    update: Operation<"json", "PATCH", Types<{ params: { id: string }; body: { title: string } }>>;
    touch: Operation<
      "json",
      "POST",
      Types<{ params: { id: string }; body: { note: string } | undefined; output: undefined }>
    >;
    comments: {
      one: Operation<"json", "GET", Types<{ params: { id: string; commentId: string } }>>;
    };
  };
  files: { read: Operation<"json", "GET", Types<{ params: { path: string[] } }>> };
  docs: { show: Operation<"json", "GET", Types<{ params: { slug?: string[] } }>> };
  loose: {
    any: Operation<"json", "POST", Types<{ body: any }>>;
    unknownBody: Operation<"json", "POST", Types<{ body: unknown }>>;
    unknown: Operation<"json", "GET", Types<{ params: { id: unknown } }>>;
  };
  media: {
    watch: Operation<"stream", "GET", Types<{ params: { id: string }; output: { text: string }; errors: { LOCKED: undefined } }>>;
    ticks: Operation<"stream", "GET", Types<{ output: number }>>;
    ask: Operation<"stream", "POST", Types<{ body: { q: string } }>>;
    download: Operation<"file", "GET", Types<{ params: { id: string }; output: Blob; errors: { LOCKED: undefined } }>>;
    export: Operation<"file", "POST", Types<{ form: { template: File | Blob }; output: Blob }>>;
    avatar: Operation<
      "json",
      "POST",
      Types<{ params: { id: string }; form: { avatar: File | Blob; album?: string }; output: Post }>
    >;
    gallery: Operation<
      "json",
      "POST",
      Types<{ params: { id: string }; form: { photos?: (File | Blob)[] } }>
    >;
    transcribe: Operation<"stream", "POST", Types<{ form: { audio: File }; output: string }>>;
  };
}
declare const manifest: Manifest<Api>;
declare const validators: Validators;
declare const maybeValidators: Validators | undefined;
const api = createClient(manifest);
const checked = createClient(manifest, { validators });
const server = createServerClient(manifest, { baseUrl: "http://127.0.0.1" });
declare const error: unknown;
const options = { signal: new AbortController().signal, headers: { a: "b" } };

export async function input() {
  // Results
  const post = await api.post.getById("1");
  assert<Equal<typeof post, Post>>();
  const meta = await api.post.getById.withMeta("1");
  assert<Equal<typeof meta, { data: Post; status: number; headers: Headers }>>();
  const touched = await api.post.touch("1");
  assert<Equal<typeof touched, undefined>>();

  // Short form
  api.post.getById({ id: "1" }, options);
  api.post.preview(1);
  api.post.preview({ id: 1, draft: true });
  api.post.touch("1", options);
  api.post.touch({ id: "1", body: { note: "x" } });
  api.loose.unknown("1");
  // @ts-expect-error wrong type of param
  api.post.getById(1);
  // @ts-expect-error `q` is required
  api.post.search("1");
  // @ts-expect-error `body` is required
  api.post.update("1");
  // @ts-expect-error two params
  api.post.comments.one("1");
  // @ts-expect-error catch-all
  api.files.read("a");
  // @ts-expect-error catch-all
  api.files.read(["a"]);
  // @ts-expect-error optional catch-all
  api.docs.show("a");
  // @ts-expect-error not a scalar
  api.loose.unknown(null);

  // Required input
  api.post.update({ id: "1", body: { title: "x" } });
  api.loose.any({ body: 1 });
  // @ts-expect-error input is required
  api.post.getById();
  // @ts-expect-error input is required
  api.post.getById(undefined);
  // @ts-expect-error `id` is required
  api.post.getById({});
  // @ts-expect-error unknown key
  api.post.getById({ id: "1", nope: 1 });
  // @ts-expect-error `body` is required
  api.post.update({ id: "1" });
  // @ts-expect-error wrong type in the body
  api.post.update({ id: "1", body: { title: 1 } });
  // @ts-expect-error the operation has no body
  api.post.getById({ id: "1", body: {} });
  // @ts-expect-error body can be anything, but must be present
  api.loose.any({});
api.loose.unknownBody({ body: null });
// @ts-expect-error `Body any` in Go is required too
api.loose.unknownBody();

  // Optional input
  api.post.list();
  api.post.list(undefined, options);
  api.post.list({ tags: ["a"] });
  api.docs.show();
  api.docs.show({});
  api.docs.show({ slug: ["a"] });
  // @ts-expect-error wrong type
  api.post.list({ page: "1" });
  // @ts-expect-error not an object
  api.post.list("1");
  // @ts-expect-error the name of the param is "slug"
  api.docs.show({ path: ["a"] });

  // No input
  api.health.ping();
  api.health.ping(undefined, options);
  // @ts-expect-error no input
  api.health.ping({});
  // @ts-expect-error no input
  api.health.ping("1");
  // @ts-expect-error options are the second argument
  api.health.ping(options);
}

export function members() {
  assert<Equal<ReturnType<typeof api.post.getById.url>, string>>();
  api.post.getById.url("1");
  api.media.download.url("1");
  // @ts-expect-error url() takes no options
  api.post.getById.url("1", options);
  // @ts-expect-error not a GET operation
  api.post.update.url;
  // @ts-expect-error unknown operation
  api.post.nope;
  // @ts-expect-error unknown namespace
  api.nope;

  api.media.watch.isError(error, "LOCKED");
  // @ts-expect-error a stream is not callable
  api.media.watch("1");
  // @ts-expect-error not on a stream
  api.media.watch.safe;
  // @ts-expect-error not on a stream
  api.media.watch.withMeta;
  // @ts-expect-error not on a stream
  api.media.watch.url;
  // @ts-expect-error not on a file
  api.media.download.withMeta;
  // @ts-expect-error not a stream
  api.post.getById.stream;
  // @ts-expect-error not a stream
  api.media.download.stream;
}

export async function streams() {
  const stream = api.media.watch.stream("1", options);
  assert<Equal<typeof stream, AsyncIterable<{ text: string }>>>();
  for await (const chunk of stream) assert<Equal<typeof chunk, { text: string }>>();
  api.media.watch.stream({ id: "1" });
  api.media.ticks.stream();
  api.media.ticks.stream(undefined, options);
  api.media.ask.stream({ body: { q: "x" } });
  server.media.watch.stream("1", { forward: false });
  // @ts-expect-error input is required
  api.media.watch.stream();
  // @ts-expect-error `body` is required
  api.media.ask.stream({});
  // @ts-expect-error options are the second argument
  api.media.ticks.stream(options);
  // @ts-expect-error only on the server client
  api.media.watch.stream("1", { forward: false });
}

export async function files() {
  const file = await api.media.download("1", options);
  assert<Equal<typeof file, FileDownload>>();
  assert<Equal<FileDownload, { blob: Blob; filename: string | undefined; contentType: string }>>();
  assert<Equal<ServerFileDownload, FileDownload>>();
  const result = await api.media.download.safe({ id: "1" });
  if (result.ok) assert<Equal<typeof result.data, FileDownload>>();
  else if (result.error.code === "LOCKED") assert<Equal<typeof result.error.data, undefined>>();
  api.media.download.isError(error, "LOCKED");
  server.media.download("1", { forward: false });
  // @ts-expect-error input is required
  api.media.download();
  // @ts-expect-error not a GET operation
  api.media.export.url;

  const blob = new Blob([]);
  const post = await api.media.avatar({ id: "1", avatar: new File([], "a"), album: "x" }, options);
  assert<Equal<typeof post, Post>>();
  api.media.avatar.safe({ id: "1", avatar: blob });
  api.media.export({ template: blob });
  api.media.transcribe.stream({ audio: new File([], "a") });
  api.media.gallery("1");
  api.media.gallery({ id: "1", photos: [blob] });
  // @ts-expect-error `avatar` is required
  api.media.avatar({ id: "1" });
  // @ts-expect-error `avatar` is required
  api.media.avatar("1");
  // @ts-expect-error not a file
  api.media.avatar({ id: "1", avatar: "x" });
  // @ts-expect-error unknown field
  api.media.avatar({ id: "1", avatar: blob, nope: 1 });
  // @ts-expect-error an array of files
  api.media.gallery({ id: "1", photos: blob });
  // @ts-expect-error the schema wants a File
  api.media.transcribe.stream({ audio: blob });
}

export async function errors() {
  if (api.post.getById.isError(error, "NO_STOCK")) {
    assert<Equal<typeof error.data, { available: number }>>();
    assert<Equal<typeof error.code, "NO_STOCK">>();
    assert<Equal<typeof error.status, number | undefined>>();
  }
  if (api.health.ping.isError(error, "VALIDATION_ERROR")) {
    assert<Equal<typeof error.data, { issues: ValidationIssue[] }>>();
  }
  if (api.health.ping.isError(error, "INVALID_RESPONSE")) {
    assert<Equal<typeof error.data, { body: string }>>();
  }
  api.health.ping.isError(error, "NETWORK_ERROR");
  api.health.ping.isError(error, "FORBIDDEN");
  // @ts-expect-error an error of another operation
  api.health.ping.isError(error, "NO_STOCK");
  // @ts-expect-error unknown code
  api.post.getById.isError(error, "NOPE");

  const result = await api.post.getById.safe("1");
  if (result.ok) {
    assert<Equal<typeof result.data, Post>>();
  } else {
    const base: BridgeError = result.error;
    void base;
    if (result.error.code === "NO_STOCK") {
      assert<Equal<typeof result.error.data, { available: number }>>();
    } else if (result.error.code === "LOCKED") {
      assert<Equal<typeof result.error.data, undefined>>();
    } else if (result.error.code === "VALIDATION_ERROR") {
      result.error.data.issues[0]?.path;
    }
    if (api.post.getById.isError(result.error, "NO_STOCK")) result.error.data.available;
    // @ts-expect-error unknown code
    result.error.code === "NOPE";
  }
}

export function serverOptions() {
  server.post.getById("1", { ...options, forward: true, cache: "no-store" });
  server.post.getById("1", { forward: false });
  server.post.getById("1", { forward: false, cache: "force-cache" });
  server.post.getById("1", { forward: false, next: { revalidate: 60, tags: ["a"] } });
  server.health.ping.safe(undefined, { forward: false, next: { revalidate: false } });
  // @ts-expect-error needs forward: false
  server.post.getById("1", { cache: "force-cache" });
  // @ts-expect-error needs forward: false
  server.post.getById("1", { forward: true, cache: "force-cache" });
  // @ts-expect-error needs forward: false
  server.post.getById("1", { next: { revalidate: 60 } });
  // @ts-expect-error only on the server client
  api.post.getById("1", { forward: false });
  // @ts-expect-error only on the server client
  api.post.getById("1", { cache: "force-cache" });
}

export function directCalls() {
  const direct: DirectRoutes = { "post.getById": () => import("./helpers") };
  assert<Equal<ReturnType<typeof createServerClient<Api>>, typeof server>>();
  createServerClient(manifest, { direct });
  createServerClient(manifest, { direct: undefined, baseUrl: "http://localhost:3000" });
  // @ts-expect-error the modules must be loaded lazily
  createServerClient(manifest, { direct: { "post.getById": {} } });
  // @ts-expect-error only on the server client
  createClient(manifest, { direct });
}

export async function validation() {
  const result = await checked.post.update.validate({ id: "1", body: { title: "x" } });
  assert<Equal<typeof result, Result<undefined, BridgeError<"VALIDATION_ERROR", { issues: ValidationIssue[] }>>>>();
  if (!result.ok) assert<Equal<typeof result.error.data.issues, ValidationIssue[]>>();

  checked.post.getById.validate("1");
  checked.post.list.validate();
  checked.post.comments.one.validate({ id: "1", commentId: "2" });
  checked.loose.any.validate({ body: 1 });
  checked.media.ask.validate({ body: { q: "x" } });
  checked.media.download.validate("1");
  checked.media.avatar.validate({ id: "1", avatar: new Blob([]) });
  // The other members stay the same.
  assert<Equal<Awaited<ReturnType<typeof checked.post.touch>>, undefined>>();
  checked.post.getById.url("1");
  checked.media.ask.stream({ body: { q: "x" } }, options);

  // @ts-expect-error input is required
  checked.post.update.validate();
  // @ts-expect-error wrong type in the body
  checked.post.update.validate({ id: "1", body: { title: 1 } });
  // @ts-expect-error it sends nothing, so it has no options
  checked.post.getById.validate("1", options);
  // @ts-expect-error no input
  checked.health.ping.validate;
  // @ts-expect-error no input
  checked.media.ticks.validate;

  // @ts-expect-error no validators
  api.post.getById.validate;
  // @ts-expect-error no validators
  createClient(manifest, {}).post.getById.validate;
  // @ts-expect-error maybe no validators
  createClient(manifest, { validators: maybeValidators }).post.getById.validate;
  // @ts-expect-error only in the browser
  server.post.getById.validate;
  // @ts-expect-error only in the browser
  createServerClient(manifest, { validators });
  // @ts-expect-error unknown option
  createClient(manifest, { validator: validators });

  // Code that works with every client.
  const clients: Client<Api, CallOptions>[] = [api, checked, server];
  void clients;
  const explicit: Client<Api, CallOptions, true> = createClient<Api>(manifest, { validators });
  void explicit;
  // @ts-expect-error no validators
  const missing: Client<Api, CallOptions, true> = api;
  void missing;
}
