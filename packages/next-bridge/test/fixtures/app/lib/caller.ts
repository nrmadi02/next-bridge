import type { BlogPost, BlogPostInput } from "../.next-bridge/generated/types";
import { api } from "./api.client";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assert = <T extends true>(_value?: T) => {};

const input: BlogPostInput = {
  id: "1",
  title: "x",
  status: "draft",
  replies: [],
  "x-headers": {},
  createdAt: "2026-01-01T00:00:00Z",
};

export async function results(error: unknown) {
  const post = await api.go.posts.getById("1");
  const title: string = post.title;
  assert<Equal<typeof post.status, "draft" | "published">>();
  assert<Equal<typeof post.subtitle, string | null>>();
  assert<Equal<(typeof post.replies)[number]["replies"][number]["createdAt"], string>>();
  assert<Equal<(typeof post)["x-headers"], { [key: string]: string }>>();

  const page = await api.go.posts.list({ tags: ["a"], page: 1 });
  assert<Equal<(typeof page.items)[number], BlogPost>>();
  const created = await api.go.posts.create({ body: { ...input, subtitle: null } });
  assert<Equal<typeof created, { sku: string }>>();
  const removed = await api.go.posts.remove("1");
  assert<Equal<typeof removed, undefined>>();

  if (api.go.posts.update.isError(error, "NO_STOCK")) {
    assert<Equal<typeof error.data, { available: number } | { days: number }>>();
  }
  if (api.go.posts.update.isError(error, "LOCKED")) assert<Equal<typeof error.data, undefined>>();

  const read = await api.ts.posts.getById("1");
  assert<Equal<typeof read.readAt, string>>();
  assert<Equal<typeof read.subtitle, string | null>>();
  const sent = await api.ts.relay.send({ body: { id: "1" } });
  assert<Equal<typeof sent, { id: string; title: string }>>();
  const files = await api.ts.myFiles.read();
  assert<Equal<typeof files, string[]>>();
  api.ts.myFiles.read({ path: ["a"], tags: ["b"] });

  for await (const chunk of api.go.updates.watch.stream()) assert<Equal<typeof chunk, BlogPost>>();
  for await (const chunk of api.ts.chat.chat.stream({ body: { prompt: "hi" } })) {
    assert<Equal<typeof chunk, { text: string; at: string }>>();
  }
  if (api.go.updates.watch.isError(error, "LOCKED")) assert<Equal<typeof error.data, undefined>>();
  return title;
}

export function mistakes(error: unknown) {
  // @ts-expect-error `id` is a string
  api.go.posts.getById(1);
  // @ts-expect-error `body` is required
  api.go.posts.update({ id: "1" });
  // @ts-expect-error `title` is a string
  api.go.posts.update({ id: "1", body: { title: 1 } });
  // @ts-expect-error unknown field
  api.go.posts.update({ id: "1", body: { title: "x", nope: 1 } });
  // @ts-expect-error not a status
  api.go.posts.create({ body: { ...input, status: "deleted" } });
  // @ts-expect-error query values cannot be null
  api.go.posts.list({ page: null });
  // @ts-expect-error an error of another operation
  api.go.posts.getById.isError(error, "NO_STOCK");
  // @ts-expect-error `title` is a string
  api.ts.posts.update({ id: "1", body: { title: 1 } });
  // @ts-expect-error a catch-all is an array
  api.ts.myFiles.read({ path: "a" });
  // @ts-expect-error a stream cannot be called like a JSON operation
  api.go.updates.watch();
  // @ts-expect-error a stream has no `safe`
  api.ts.chat.chat.safe;
  // @ts-expect-error a JSON operation cannot be streamed
  api.go.posts.list.stream;
  // @ts-expect-error `prompt` is a string
  api.ts.chat.chat.stream({ body: { prompt: 1 } });
  // @ts-expect-error unknown operation
  api.go.posts.nope;
}
