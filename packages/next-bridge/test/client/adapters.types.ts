// Checked by `pnpm typecheck`. Never executed.
import { QueryClient, useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import useSWR from "swr";
import { createClient } from "../../src/client";
import { createServerClient } from "../../src/client/server";
import type { Manifest, Operation } from "../../src/codegen/ir";
import type { Types } from "./helpers";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assert = <T extends true>(_value?: T) => {};

type Post = { id: string; title: string };
type Update = { id: string; body: { title: string } };
interface Api {
  ping: Operation<"json", "GET", Types<{ output: undefined }>>;
  loose: Operation<"json", "GET", Types<{ output: any }>>;
  getById: Operation<"json", "GET", Types<{ params: { id: string }; output: Post; errors: { LOCKED: undefined } }>>;
  list: Operation<"json", "GET", Types<{ query: { page?: number }; output: Post[] | undefined }>>;
  update: Operation<"json", "PATCH", Types<{ params: { id: string }; body: { title: string }; output: Post }>>;
  remove: Operation<"json", "DELETE", Types<{ params: { id: string }; output: undefined }>>;
  clear: Operation<"json", "POST", Types<{ output: undefined }>>;
  filter: Operation<"json", "POST", Types<{ query: { page?: number } }>>;
  download: Operation<"file", "GET", Types<{ output: Blob }>>;
  export: Operation<"file", "POST", Types<{ output: Blob }>>;
  watch: Operation<"stream", "GET", Types<{ output: string }>>;
}
declare const manifest: Manifest<Api>;
const api = createClient(manifest);
const server = createServerClient(manifest);
const queries = new QueryClient();
const headers = { a: "b" };

export function useQueries() {
  const post = useQuery(api.getById.queryOptions("1"));
  assert<Equal<typeof post.data, Post | undefined>>();
  assert<Equal<typeof post.error, Error | null>>();
  if (api.getById.isError(post.error, "LOCKED")) assert<Equal<typeof post.error.code, "LOCKED">>();
  const suspense = useSuspenseQuery(api.getById.queryOptions({ id: "1" }, { headers }));
  assert<Equal<typeof suspense.data, Post>>();

  const title = useQuery({
    ...api.getById.queryOptions("1"),
    enabled: false,
    select: (data) => {
      assert<Equal<typeof data, Post>>();
      return data.title;
    },
  });
  assert<Equal<typeof title.data, string | undefined>>();

  // No content is null.
  const ping = useSuspenseQuery(api.ping.queryOptions());
  assert<Equal<typeof ping.data, null>>();
  const list = useSuspenseQuery(api.list.queryOptions({ page: 1 }));
  assert<Equal<typeof list.data, Post[] | null>>();
  const loose = useSuspenseQuery(api.loose.queryOptions());
  assert<Equal<typeof loose.data, any>>();

  api.list.queryOptions();
  api.list.queryOptions(undefined, { headers });
  // @ts-expect-error input is required
  api.getById.queryOptions();
  // @ts-expect-error wrong type of param
  api.getById.queryOptions(1);
  // @ts-expect-error React Query gives the signal
  api.getById.queryOptions("1", { signal: new AbortController().signal });
  // @ts-expect-error only on the server client
  api.getById.queryOptions("1", { forward: false });
}

export async function keys() {
  await queries.invalidateQueries({ queryKey: api.getById.queryKey() });
  await queries.invalidateQueries({ queryKey: api.getById.queryKey("1") });
  api.getById.queryKey({ id: "1" });
  api.ping.queryKey();
  // @ts-expect-error wrong type of param
  api.getById.queryKey(1);
  // @ts-expect-error the key does not depend on options
  api.getById.queryKey("1", { headers });
}

export async function prefetch() {
  await queries.prefetchQuery(server.getById.queryOptions("1"));
  const post = await queries.fetchQuery(server.getById.queryOptions("1", { forward: false, cache: "force-cache" }));
  assert<Equal<typeof post, Post>>();
  // @ts-expect-error needs forward: false
  server.getById.queryOptions("1", { cache: "force-cache" });
  // @ts-expect-error needs forward: false
  server.getById.swr("1", { next: { revalidate: 1 } });
  // @ts-expect-error needs forward: false
  server.update.mutationOptions({ cache: "force-cache" });
}

export function useMutations() {
  const update = useMutation({
    ...api.update.mutationOptions({ headers }),
    onSuccess: (data, variables) => {
      assert<Equal<typeof data, Post>>();
      assert<Equal<typeof variables, Update>>();
    },
  });
  assert<Equal<typeof update.data, Post | undefined>>();
  assert<Equal<typeof update.variables, Update | undefined>>();
  update.mutate({ id: "1", body: { title: "x" } }, { onSettled: () => {} });
  // @ts-expect-error input is required
  update.mutate();
  // @ts-expect-error `body` is required
  update.mutate("1");
  // @ts-expect-error wrong type in the body
  update.mutate({ id: "1", body: { title: 1 } });

  const remove = useMutation(api.remove.mutationOptions());
  assert<Equal<typeof remove.data, undefined>>();
  remove.mutate("1");
  remove.mutate({ id: "1" });
  // @ts-expect-error input is required
  remove.mutate();
  // @ts-expect-error wrong type of param
  remove.mutate(1);

  const clear = useMutation(api.clear.mutationOptions());
  clear.mutate();
  clear.mutate(undefined, { onSuccess: () => {} });
  // @ts-expect-error no input
  clear.mutate("1");

  const filter = useMutation(api.filter.mutationOptions());
  filter.mutate();
  filter.mutate({ page: 1 });
  // @ts-expect-error wrong type
  filter.mutate({ page: "1" });

  // @ts-expect-error options are the only argument
  api.update.mutationOptions({ id: "1", body: { title: "x" } });
  // @ts-expect-error a mutation cannot be aborted
  api.update.mutationOptions({ signal: new AbortController().signal });
}

export function useSwr() {
  const post = useSWR(...api.getById.swr("1"));
  assert<Equal<typeof post.data, Post | undefined>>();
  const suspense = useSWR(...api.getById.swr({ id: "1" }, { headers }), { suspense: true });
  assert<Equal<typeof suspense.data, Post>>();
  const [key, fetcher] = api.list.swr();
  const list = useSWR(key.length > 1 ? key : null, fetcher);
  assert<Equal<typeof list.data, Post[] | undefined>>();
  assert<Equal<Awaited<ReturnType<ReturnType<typeof api.ping.swr>[1]>>, undefined>>();
  // @ts-expect-error input is required
  api.getById.swr();
  // @ts-expect-error SWR has no signal
  api.getById.swr("1", { signal: new AbortController().signal });
}

export function members() {
  // @ts-expect-error a GET operation
  api.getById.mutationOptions;
  // @ts-expect-error not a GET operation
  api.update.queryOptions;
  // @ts-expect-error not a GET operation
  api.update.queryKey;
  // @ts-expect-error not a GET operation
  api.update.swr;
  // @ts-expect-error a file
  api.download.queryOptions;
  // @ts-expect-error a file
  api.download.queryKey;
  // @ts-expect-error a file
  api.download.swr;
  // @ts-expect-error a file
  api.export.mutationOptions;
  // @ts-expect-error a stream
  api.watch.queryOptions;
  // @ts-expect-error a stream
  api.watch.swr;
}
