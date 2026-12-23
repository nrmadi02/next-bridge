# React Query and SWR

[React Query](https://tanstack.com/query) and [SWR](https://swr.vercel.app) load data in Client Components, keep it in a cache, and load it again when it is old. next-bridge gives both the key, the function, and the types. It works with the versions that you install yourself: next-bridge does not import either of them. It is tested with React Query 5 and SWR 2.

| Member | On | Result |
|---|---|---|
| `call.queryOptions(input)` | `GET` | `{ queryKey, queryFn }` for `useQuery`, `prefetchQuery`, and others |
| `call.mutationOptions()` | Other methods | `{ mutationKey, mutationFn }` for `useMutation` |
| `call.swr(input)` | `GET` | `[key, fetcher]` for `useSWR` |
| `call.queryKey(input)` | `GET` | The key that `queryOptions` and `swr` use |

They exist for routes that return JSON, and not for [streams](streaming.md) and [files](files.md). Both clients have them, in `lib/api.client.ts` and `lib/api.server.ts`, with the same keys.

The examples on this page call the notes from [Authentication](authentication.md).

## Keys

A key is the name of the call and its input:

<!-- source: shared/examples/keys.ts#keys -->
```ts
api.posts.list.queryKey({ tags: ["go"], limit: 10 }); // ["posts.list", { tags: ["go"], limit: 10 }]
api.posts.getById.queryKey("42"); // ["posts.getById", { id: "42" }]
api.posts.list.queryKey(); // ["posts.list"]
```

- The short form `"42"` has the same key as `{ id: "42" }`. Properties that are `undefined` are left out.
- Without input, `queryKey()` is the beginning of all keys of this call. Use it to load everything again after a change.
- The [options](calling-routes.md#options) of a call are not part of the key. If you send a header that changes the result, add its value to the key yourself.
- The user is not part of the key either. Empty the cache when someone logs out, for example with `queryClient.clear()`.
- Making a key does not check the input. A wrong input fails when the request starts.

## React Query

### Set up

<!-- source: shared/app/react-query/providers.tsx -->
```tsx
"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { isTemporary } from "@/lib/retry";

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60_000, // with 0, the browser loads prefetched data again right away
            retry: (failures, error) => failures < 3 && isTemporary(error),
          },
        },
      }),
  );
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
```

`isTemporary` is explained in [Retries](#retries).

### Load and change data

<!-- source: shared/app/react-query/notes.tsx -->
```tsx
"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api.client";

export function Notes() {
  const [search, setSearch] = useState("");
  const [text, setText] = useState("");

  const notes = useQuery(api.notes.list.queryOptions({ search: search || undefined }));

  const queryClient = useQueryClient();
  // The key without input matches the lists of all searches.
  const reload = () => queryClient.invalidateQueries({ queryKey: api.notes.list.queryKey() });
  const creation = useMutation({ ...api.notes.create.mutationOptions(), onSuccess: reload });
  const removal = useMutation({ ...api.notes.remove.mutationOptions(), onSuccess: reload });

  return (
    <section>
      <input aria-label="Search" value={search} onChange={(event) => setSearch(event.target.value)} />
      {notes.error && <p>The notes could not be loaded</p>}
      <ul>
        {notes.data?.items.map((note) => (
          <li key={note.id}>
            {note.text} <button onClick={() => removal.mutate(note.id)}>Delete</button>
          </li>
        ))}
      </ul>
      <input aria-label="Text" value={text} onChange={(event) => setText(event.target.value)} />
      <button onClick={() => creation.mutate({ body: { text } })}>Add</button>
      {creation.error && <p>{messageOf(creation.error)}</p>}
    </section>
  );
}

function messageOf(error: Error) {
  if (api.notes.create.isError(error, "VALIDATION_ERROR")) return "Write 1 to 200 characters";
  if (api.notes.create.isError(error, "UNAUTHORIZED")) return "Log in first";
  return "The note was not saved";
}
```

- The variables of a mutation are the input of the call, also in its short form: `removal.mutate(note.id)`.
- React Query matches the beginning of a key, also inside the input. `queryKey({ search: "a" })` matches `{ search: "a", page: 2 }` too.
- If a component is gone before its data arrives, React Query cancels the request.
- To wait for an input, add `enabled`: `useQuery({ ...api.posts.getById.queryOptions(id), enabled: id !== "" })`.
- Options of the call are the second argument, as in `queryOptions(input, { headers })`. For a mutation, they are the only one: `mutationOptions({ headers })`.

React Query does not accept `undefined` as data. If a route returns nothing, the data is `null`.

`getQueryData` does not know the type of the data, because a key is only a list. Give it the type:

<!-- source: shared/examples/keys.ts#cached -->
```ts
const options = api.posts.getById.queryOptions("42");
await queryClient.prefetchQuery(options);
type Post = Awaited<ReturnType<typeof options.queryFn>>;
const post = queryClient.getQueryData<Post>(options.queryKey);
```

### Load on the server first

A Server Component can load the data, so that it is in the HTML. The browser finds it under the same key, and sends no request:

<!-- source: shared/app/react-query/page.tsx -->
```tsx
import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import { Suspense } from "react";
import { api } from "@/lib/api.server";
import { Notes } from "./notes";
import { Providers } from "./providers";

async function PrefetchedNotes() {
  const queryClient = new QueryClient(); // a new one for each request, so that visitors share nothing
  await queryClient.prefetchQuery(api.notes.list.queryOptions());
  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <Notes />
    </HydrationBoundary>
  );
}

export default function Page() {
  return (
    <Providers>
      <Suspense>
        <PrefetchedNotes />
      </Suspense>
    </Providers>
  );
}
```

- Set a `staleTime` above 0, as in [Set up](#set-up). Otherwise the browser loads the data again right away.
- `prefetchQuery` does not throw. If it fails, the browser tries again.
- `<Suspense>` is needed [with Cache Components](calling-routes.md#suspense).

## SWR

### Load and change data

<!-- source: shared/app/swr/notes.tsx -->
```tsx
"use client";

import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import useSWRMutation from "swr/mutation";
import { api } from "@/lib/api.client";

export function Notes() {
  const [search, setSearch] = useState("");
  const [text, setText] = useState("");

  const notes = useSWR(...api.notes.list.swr({ search: search || undefined }), {
    revalidateOnMount: false, // the first list was prefetched
  });

  const { mutate } = useSWRConfig();
  const [list] = api.notes.list.queryKey();
  // The first item of a key is the name of the call, so this matches the lists of all searches.
  const reload = () => mutate((key) => Array.isArray(key) && key[0] === list);
  const creation = useSWRMutation(
    "create a note",
    (_key, { arg }: { arg: string }) => api.notes.create({ body: { text: arg } }),
    { onSuccess: reload, throwOnError: false },
  );
  const removal = useSWRMutation("delete a note", (_key, { arg }: { arg: string }) => api.notes.remove(arg), {
    onSuccess: reload,
    throwOnError: false,
  });

  return (
    <section>
      <input aria-label="Search" value={search} onChange={(event) => setSearch(event.target.value)} />
      {notes.error && <p>The notes could not be loaded</p>}
      <ul>
        {notes.data?.items.map((note) => (
          <li key={note.id}>
            {note.text} <button onClick={() => removal.trigger(note.id)}>Delete</button>
          </li>
        ))}
      </ul>
      <input aria-label="Text" value={text} onChange={(event) => setText(event.target.value)} />
      <button onClick={() => creation.trigger(text)}>Add</button>
      {creation.error && <p>{messageOf(creation.error)}</p>}
    </section>
  );
}

function messageOf(error: unknown) {
  if (api.notes.create.isError(error, "VALIDATION_ERROR")) return "Write 1 to 200 characters";
  if (api.notes.create.isError(error, "UNAUTHORIZED")) return "Log in first";
  return "The note was not saved";
}
```

- `mutate` with a function loads all matching lists again. `useSWRMutation(api.notes.list.queryKey(), ...)` is shorter, but loads only the list with exactly this key again.
- SWR does not cancel a request when the component is gone. It runs to its end.
- To wait for an input, pass `null` as the key: `const [key, fetcher] = api.posts.getById.swr(id)`, then `useSWR(id ? key : null, fetcher)`.
- If a route returns nothing, the data is `undefined`. That looks the same as data that is still loading, so use `isLoading`.

### Load on the server first

The Server Component passes the data on as `fallback`:

<!-- source: shared/app/swr/page.tsx -->
```tsx
import { Suspense } from "react";
import { unstable_serialize } from "swr";
import { api } from "@/lib/api.server";
import { Notes } from "./notes";
import { Providers } from "./providers";

async function PrefetchedNotes() {
  const [key, fetcher] = api.notes.list.swr();
  return (
    <Providers fallback={{ [unstable_serialize(key)]: await fetcher() }}>
      <Notes />
    </Providers>
  );
}

export default function Page() {
  return (
    <Suspense>
      <PrefetchedNotes />
    </Suspense>
  );
}
```

<!-- source: shared/app/swr/providers.tsx -->
```tsx
"use client";

import type { ReactNode } from "react";
import { SWRConfig } from "swr";
import { isTemporary } from "@/lib/retry";

export function Providers({ fallback, children }: { fallback: Record<string, unknown>; children: ReactNode }) {
  return (
    <SWRConfig
      value={{
        fallback,
        provider: () => new Map(), // a new cache for each visit, because an old one would hide `fallback`
        shouldRetryOnError: isTemporary,
      }}
    >
      {children}
    </SWRConfig>
  );
}
```

- By default, SWR loads this data again when the component appears. `revalidateOnMount: false` in `useSWR` above prevents it. Use it only if the first key was loaded on the server, because SWR then does not load that key by itself.
- `revalidateIfStale: false` prevents it too. But then SWR also does not load a list again that changed while it was not on the page.
- The `provider` gives each visit a new cache. The global cache of SWR would show the data of the last visit, and hide the new `fallback`.
- Here, `fetcher()` throws if the call fails. Handle the error in the page, as in [Authentication](authentication.md#use-it-in-a-server-component).

## Errors

`error` is the `BridgeError` of the call, but both libraries give it a general type. `isError` checks the code, and gives the type of `data`, as in `messageOf` above. See [Errors](errors.md#handle-errors).

An input that [the browser rejects](validation.md#in-the-browser) becomes the same kind of error, without a request.

## Retries

By default, both libraries repeat a query after every error: React Query three times, and SWR without a limit, with longer and longer pauses. That includes errors that stay the same, such as `VALIDATION_ERROR` and `UNAUTHORIZED`. The user then sees the message only after some seconds.

This function finds the errors that can go away:

<!-- source: shared/lib/retry.ts -->
```ts
import { BridgeError } from "next-go-bridge/client";

/** Whether the same request can succeed later. A wrong input or a missing login stays wrong. */
export function isTemporary(error: unknown): boolean {
  if (!(error instanceof BridgeError)) return false;
  return error.code === "NETWORK_ERROR" || (error.status ?? 0) >= 500;
}
```

Pass it to `retry` in React Query, and to `shouldRetryOnError` in SWR, as in the two providers above. Mutations are not repeated by default.
