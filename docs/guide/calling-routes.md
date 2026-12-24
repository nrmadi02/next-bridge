# Calling routes

`init` creates two files that export `api`:

- `lib/api.client.ts` for Client Components. It works only in the browser, so call it in event handlers and effects.
- `lib/api.server.ts` for Server Components, Server Actions, and Route Handlers.

Both have the same functions. This page calls the routes from [Writing routes](writing-routes.md).

## Input

<!-- source: shared/examples/calls.ts#input -->
```ts
// Path and query parameters are at the top level.
await api.posts.getById({ id: "42" });
await api.posts.list({ tags: ["go", "web"], limit: 10 });

// A JSON body is in `body`.
await api.posts.update({ id: "42", body: { title: "New title" } });

// A catch-all segment is an array.
await api.files.read({ path: ["reports", "2026", "summary"] });

// Without input
await api.health.ping();
```

If the only required input is one path parameter, you can pass just its value:

<!-- source: shared/examples/calls.ts#short -->
```ts
await api.posts.getById("42"); // the same as getById({ id: "42" })
```

A path parameter cannot be empty, `.`, or `..`. The call then throws a `TypeError` and sends nothing.

In the browser, next-bridge also checks the other values before it sends a request, see [Validation](validation.md#in-the-browser).

## Options

The second argument has the options. If a route has no input, pass `undefined` first:

<!-- source: shared/examples/calls.ts#options -->
```ts
const controller = new AbortController();

await api.posts.getById("42", {
  signal: controller.signal,
  headers: { "X-Request-Id": crypto.randomUUID() },
});

await api.health.ping(undefined, { signal: controller.signal });
```

| Option | Where | Meaning |
|---|---|---|
| `signal` | Both | Cancels the request. The call then throws the reason of the signal, normally an `AbortError` |
| `headers` | Both | Extra request headers |
| `forward` | Server | `false` does not send the cookies and headers of the visitor, see [Cookies and headers](#cookies-and-headers) |
| `cache`, `next` | Server | The caching options of `fetch` in Next.js, see [Caching](#caching) |

### One function for all requests

In the browser, `createClient` has the option `fetch`. Your function then sends the requests of all calls, also of streams and files. Change `lib/api.client.ts`, for example to send a CSRF token, and to open the login page after a 401:

<!-- source: shared/lib/api.fetch.ts -->
```ts
import { createClient } from "next-go-bridge/client";
import { manifest } from "../.next-bridge/generated/manifest.client";
import { validators } from "../.next-bridge/generated/manifest.validators";

const csrfToken = () => document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? "";

export const api = createClient(manifest, {
  validators,
  fetch: async (request) => {
    request.headers.set("X-CSRF-Token", csrfToken());
    const response = await fetch(request);
    if (response.status === 401) location.assign("/login");
    return response;
  },
});
```

- `request` is a normal `Request`, with the URL, the body, the headers of the call, and its `signal`.
- An input that [the browser rejects](validation.md#in-the-browser) does not get there.
- The call still gets the response, so it also fails with `UNAUTHORIZED`.
- If your function throws, the call fails with a `NETWORK_ERROR`, and your error is its `cause`.
- If you cancel a call, it ends at once, also if your function does not use the `signal`.

To send a request again, copy it before the first `fetch`. This client gets a new session after a 401. `renew` is your own function. It adds 1 to `renewals` if it succeeds, and returns `false` if the user has to log in again:

<!-- source: shared/lib/api.renew.ts#client -->
```ts
let renewal: Promise<boolean> | undefined;
let renewals = 0;

export const api = createClient(manifest, {
  validators,
  fetch: async (request) => {
    const before = renewals;
    const copy = request.clone(); // the body of a request can be read only once
    const response = await fetch(request);
    if (response.status !== 401 || isAuth(request)) return response;

    // If the tokens are new since the request was sent, it only has to be sent again.
    if (before === renewals) {
      // Calls that fail at the same time wait for the same renewal.
      renewal ??= renew().finally(() => (renewal = undefined));
      if (!(await renewal)) return response; // so the call fails with UNAUTHORIZED
    }
    return fetch(copy);
  },
});
```

- Without the shared `renewal`, five calls that fail together would renew the session five times.
- `isAuth` is true for the requests to log in and to renew. For these, a 401 has another reason.

[Refresh tokens](refresh-tokens.md#in-the-browser) has the whole file, and the routes for it.

`createServerClient` does not have this option. It already [forwards the cookies and headers](#cookies-and-headers) of the visitor.

## Results

A call returns the data, or throws a `BridgeError`. There are other forms:

| Form | Result |
|---|---|
| `call(input)` | The data |
| `call.safe(input)` | `{ ok: true, data }` or `{ ok: false, error }` |
| `call.withMeta(input)` | `{ data, status, headers }` |
| `call.isError(error)`, `call.isError(error, code)` | Whether a caught error is from this call, or has this code, see [Errors](errors.md#handle-errors) |
| `call.validate(input)` | `{ ok: true }` or `{ ok: false, error }`, [without a request](validation.md#in-the-browser). Only in the browser |
| `call.schema()` | The same check as a Standard Schema, for [form libraries](forms.md). Only in the browser |
| `call.url(input)` | The URL. Only for `GET` routes |
| `call.queryOptions(input)`, `call.queryKey(input)`, `call.swr(input)`, `call.mutationOptions()` | For [React Query and SWR](react-query-and-swr.md) |
| `call.stream(input)` | The chunks of a [stream](streaming.md). A stream has only `stream`, `validate`, `schema`, and `isError` |

A [download](files.md#download-a-file) returns `{ blob, filename, contentType }`, and has no `withMeta` and no members for React Query and SWR.

### safe

<!-- source: shared/examples/calls.ts#safe -->
```ts
const result = await api.posts.getById.safe("42");
if (result.ok) console.log(result.data.title);
else console.log(result.error.code, result.error.status);
```

`safe` still throws if you cancel the request, or if next-bridge cannot build a URL from the input. [Errors](errors.md) explains the codes.

### withMeta

<!-- source: shared/examples/calls.ts#meta -->
```ts
const { data, status, headers } = await api.posts.create.withMeta({
  body: { title: "Hello", status: "draft", tags: [] },
});
console.log(data.id, status, headers.get("location"));
```

### url

<!-- source: shared/examples/calls.ts#url -->
```ts
const url = api.posts.list.url({ tags: ["go", "web"], limit: 10 });
// "/api/posts?tags=go&tags=web&limit=10"
```

The URL is relative, and includes the `basePath` and `trailingSlash` of your Next.js config.

## Types for your own code

The types of a call are also available by themselves, for example for the props of a component:

<!-- source: shared/app/posts/edit/post-editor.tsx -->
```tsx
"use client";

import type { InferError, InferInput, InferOutput } from "next-go-bridge/client";
import { useState } from "react";
import { api } from "@/lib/api.client";

type Post = InferOutput<typeof api.posts.getById>;
type Changes = InferInput<typeof api.posts.update>["body"];
type UpdateError = InferError<typeof api.posts.update>;

export function PostEditor({ post }: { post: Post }) {
  const [changes, setChanges] = useState<Changes>({ title: post.title });
  const [error, setError] = useState<UpdateError>();

  async function save() {
    const result = await api.posts.update.safe({ id: post.id, body: changes });
    setError(result.ok ? undefined : result.error);
  }

  return (
    <section>
      <input aria-label="Title" value={changes.title} onChange={(event) => setChanges({ title: event.target.value })} />
      <button onClick={save}>Save</button>
      {error && <p>{messageOf(error)}</p>}
    </section>
  );
}

function messageOf(error: UpdateError) {
  return error.code === "POST_LOCKED" ? `Locked by ${error.data.lockedBy}` : "The post was not saved";
}
```

| Type | Result |
|---|---|
| `InferInput<typeof call>` | The input as an object, without the short form. `undefined` if there is no input |
| `InferOutput<typeof call>` | The data. For a stream, one chunk. For a download, `{ blob, filename, contentType }` |
| `InferError<typeof call>` | All errors of the call, as in the result of `safe` |

They take a call, such as `typeof api.posts.update`, and not a group of calls, such as `typeof api.posts`. On the server, import them from `next-go-bridge/client/server`.

## On the server

<!-- source: shared/app/posts/page.tsx -->
```tsx
import { Suspense } from "react";
import { api } from "@/lib/api.server";

async function Post() {
  const post = await api.posts.getById("42");
  return <h1>{post.title}</h1>;
}

export default function Page() {
  return (
    <Suspense>
      <Post />
    </Suspense>
  );
}
```

The server client sends an HTTP request to your own app. It uses the first of these addresses:

1. The `baseUrl` option of `createServerClient`
2. The environment variable `NEXT_BRIDGE_URL`
3. `http://127.0.0.1:$PORT`, the address of `next dev` and `next start` on the same machine

It never uses the `Host` header of the request. With a false `Host`, the cookies would go to another server.

Set the address only if the app does not listen on `127.0.0.1`, see [Deployment](deployment.md#the-address-of-the-app). In code, that is:

<!-- source: shared/lib/api.other.ts -->
```ts
import { createServerClient } from "next-go-bridge/client/server";
import { manifest } from "../.next-bridge/generated/manifest.server";

export const api = createServerClient(manifest, { baseUrl: "https://internal.example.com" });
```

A redirect is not followed. It becomes an `INVALID_RESPONSE` error. See [Redirects](errors.md#redirects) for what to do instead.

For routes in TypeScript, you can also turn on [direct calls](direct-calls.md), which skip HTTP. They also skip `proxy.ts`, so read that page first.

### Suspense

By default, a call forwards cookies and is not cached, so it can only run when a visitor opens the page. With Cache Components, which new Next.js apps turn on, the component that makes the call must then be inside `<Suspense>`, as above. Otherwise `next build` fails.

### Cookies and headers

The server client forwards `cookie`, `authorization`, `x-request-id`, and `accept-language` from the visitor to your route. If you change a cookie in a Server Action, the next call in that action sends the new value.

If a route sets a cookie, a Server Action or a Route Handler passes it on to the browser. This Server Action logs a visitor in:

<!-- source: shared/app/login/actions.ts -->
```ts
"use server";

import { api } from "@/lib/api.server";

export async function login(form: FormData) {
  await api.session.login({
    body: { user: String(form.get("user")), password: String(form.get("password")) },
  });
}
```

[Authentication](authentication.md) has the route behind it.

A Server Component cannot set cookies, because Next.js has already started the response. next-bridge then ignores the cookie, and shows a warning in development.

> [!IMPORTANT]
> Use cookie values that are safe in a URL, such as hex, or base64url without padding. Next.js encodes the other characters when it passes the cookie on, and `r.Cookie` in Go does not decode them.

### Caching

Calls are not cached, unless you ask for it. Caching needs `forward: false`, so that the data of one visitor never ends up in a cache for all. TypeScript reports an error without it.

<!-- source: shared/app/health/page.tsx -->
```tsx
import { connection } from "next/server";
import { Suspense } from "react";
import { api } from "@/lib/api.server";

async function Health() {
  await connection(); // wait for a request, because the server does not run during `next build`
  const health = await api.health.ping(undefined, { forward: false, next: { revalidate: 60 } });
  return <p>Checked at {health.checkedAt}</p>;
}

export default function Page() {
  return (
    <Suspense>
      <Health />
    </Suspense>
  );
}
```

With `forward: false`, the cookies that the route sets are ignored too.

### During `next build`

The server of your app does not run during `next build`. next-bridge does not contact `127.0.0.1` then, because another program could answer, such as `next dev`, and its data would be stored in your pages.

- A call that forwards cookies, or is not cached, runs when a visitor opens the page.
- A call with a cache can run during the build. Without Cache Components, it stops the build with a `NETWORK_ERROR`. Use `await connection()` before the call, as above, or set `NEXT_BRIDGE_URL` to a server that is running.
