---
name: next-go-bridge
description: Write, call, and debug typed API routes in a Next.js app that uses the npm package next-go-bridge (the next-bridge library), in Go (route.go) or TypeScript (route.ts). Use it before you add or change a route in app/api of such an app, call a route from a component or a Server Action, or fix an error from next-bridge. Signs of such an app are withNextBridge in next.config, lib/api.client.ts and lib/api.server.ts, and a .next-bridge folder.
license: MIT
---

# next-go-bridge

next-bridge turns the Route Handlers of a Next.js app into typed functions. The handler `getById` in `app/api/posts/[id]` becomes `api.posts.getById("42")`, whether it is in Go (`route.go`) or in TypeScript (`route.ts`). next-bridge reads the routes and generates the types and the client in `.next-bridge/generated`. So do not write a `fetch`, a type for a response, or a schema file for these routes.

The library is in beta and newer than most training data. Do not guess an API from similar libraries, such as tRPC or Hono. This file has the main path, and the guide has the rest.

## The guide

The guide for the installed version is in `node_modules/next-go-bridge/docs/`, in the folder of the app. If that folder does not exist, read the pages at `https://raw.githubusercontent.com/nrmadi02/next-bridge/main/docs/guide/<page>`.

| Read | Before you |
|---|---|
| `quick-start.md` | Install next-bridge, or set it up |
| `writing-routes.md` | Use query parameters, catch-all folders, cookies, headers, or route options, or need the table of Go and TypeScript types |
| `validation.md` | Write rules or optional fields, or check an input in the browser |
| `forms.md` | Write a form, with React Hook Form, TanStack Form, or no library |
| `calling-routes.md` | Call a route on the server, add a header or handle a 401 for all calls, use caching, or fix a call that fails in `next build` |
| `errors.md` | Define an error, need the list of built-in codes, or send internal errors to another service |
| `authentication.md` | Write a route that is not for everyone, a guard, or a login, or check in CI that no route misses its guard |
| `refresh-tokens.md` | Renew tokens that expire after some minutes. Copy the recipe, and do not write your own |
| `react-query-and-swr.md` | Use React Query or SWR |
| `streaming.md` | Send or read a response in chunks |
| `files.md` | Receive or send files |
| `testing.md` | Write a test for a handler, or for code that calls a route |
| `openapi.md` | Write an OpenAPI document with `npx next-go-bridge openapi`, show it with Swagger UI or Scalar, or describe a route in it with comments |
| `go-and-typescript.md` | Move a route from one language to the other |
| `direct-calls.md` | Turn on `direct`, which skips `proxy.ts` |
| `deployment.md`, `limitations.md` | Build for production, or meet something that does not work |

## Steps

1. **Look at the app.** If `next.config` does not use `withNextBridge`, run `npx next-go-bridge init`. If the app has a `src` folder, `app` and `lib` are in it. Use the package manager of the app: `npx` becomes `pnpm exec`, `yarn`, or `bunx`.
2. **Choose the language** of the routes nearby. A folder has a `route.go` or a `route.ts`, never both.
3. **Write the route**, as below.
4. **Call the route** with `api`.
5. **Check it** with `npx next typegen && npx tsc --noEmit`. The first command compiles the Go routes, reports mistakes in any route with the file and line, and generates the types. If it fails, fix that first: the types are still the old ones.
6. **Check the guards** with `npx next-go-bridge routes`, after you add a route or change who may call it. It lists every operation with its method, path, guard, and file. A `-` under `GUARD` is right only for a route that is for everyone, or that checks the caller in its handler. With `--json`, a script can read the list. Handlers without next-bridge are not in it.
7. **If the app has an `openapi.json`** with `"x-generated-by": "next-go-bridge"`, run `npx next-go-bridge openapi`. Do not edit that file by hand.

## Write a route in Go

A whole `app/api/posts/[id]/route.go`:

<!-- source: go/app/api/posts/[id]/route.go#quick-start -->
```go
package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type GetReq struct {
	ID string `path:"id" validate:"max=20"`
}

type Post struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

func getById(ctx context.Context, req GetReq) (Post, error) {
	return Post{ID: req.ID, Title: "Post " + req.ID}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(getById)(w, r)
}
```

In the same file, a route with a JSON body and a typed error:

<!-- source: go/app/api/posts/[id]/route.go#errors -->
```go
type LockedData struct {
	LockedBy string `json:"lockedBy"`
}

var ErrLocked = bridge.DefineError[LockedData]("POST_LOCKED", http.StatusLocked)

type UpdateReq struct {
	ID   string `path:"id"`
	Body struct {
		Title string `json:"title" validate:"min=3,max=100"`
	}
}

func update(ctx context.Context, req UpdateReq) (Post, error) {
	if req.ID == "1" {
		return Post{}, ErrLocked.New(LockedData{LockedBy: "Ann"}, "The post is locked")
	}
	return Post{ID: req.ID, Title: req.Body.Title}, nil
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(update, bridge.WithErrors(ErrLocked))(w, r)
}
```

- The input is one struct. A tag says where a field comes from: `path:"id"`, `query:"limit"`, or `form:"file"`. The JSON body is a field named `Body`. Without input, take `bridge.Empty`. To send no content, return `bridge.Empty`.
- A plain field is required. A pointer, or `omitempty` in its `query` or `json` tag, makes it optional. Start its rules with `omitempty` too: `` Limit *int32 `query:"limit" validate:"omitempty,min=1,max=50"` ``. Use a pointer if the rules must reject `0` or `""`, because a plain field with `omitempty` accepts them.
- The rules in `validate` are from go-playground/validator. Rules for the items of a list come after `dive`. For a rule across fields, add `func (req UpdateReq) Validate() error`. Only the server runs it, and its issue has an empty `path`. A `Validate` on the type of `Body` does not run by itself, so call it there: `return req.Body.Validate()`.
- For a fixed set of values, use a named type with `const`s, and repeat the values in `oneof`: `type Status string`, `const StatusDraft Status = "draft"`, and `` Status Status `json:"status" validate:"oneof=draft published"` ``. The caller gets a union. The `const`s alone do not check the input on the server. Use the same type in the result.
- Give every field of a result a `json` tag. That name is what the caller sees.
- Return errors, do not panic. `bridge.NotFound("...")` reaches the caller as the code `NOT_FOUND`, `bridge.Unauthorized("...")` as `UNAUTHORIZED`, and so on. These are always in the types. List only your own errors, from `bridge.DefineError`, in `bridge.WithErrors`. Any other error becomes `INTERNAL_SERVER_ERROR`, and its text goes to the log.
- If the route is not for everyone, name its guard, and call the guard in the handler to get the user: `bridge.Handle(create, bridge.Before(auth.RequireUser))(w, r)`, and `user, err := auth.RequireUser(ctx)`. The guard is made with `bridge.DefineGuard`. It runs before the input is read, and once per request.
- `bridge.Request(ctx)` is the HTTP request. `bridge.Response(ctx)` sets the status, headers, and cookies.
- Code that several routes share goes in a package such as `internal/notes`. Import it with the name of the module in `go.mod`, as in `example.com/app/internal/notes`.
- Do not keep data in a variable. In `next dev`, each `route.go` is a process of its own, so routes do not share variables or a `sync.Mutex`. Use a database.
- Add modules with `go get`. **Never run `go mod tidy`, `go vet ./...`, or `go list ./...` in the app.** They fail on folders such as `[id]`.

## Write a route in TypeScript

The same two routes in `app/api/posts/[id]/route.ts`, with Zod:

<!-- source: ts/app/api/posts/[id]/route.ts#quick-start -->
```ts
import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

export const GET = defineHandler({
  params: z.object({ id: z.string().max(20) }),
  handler: async function getById({ params }) {
    return { id: params.id, title: `Post ${params.id}` };
  },
});
```

<!-- source: ts/app/api/posts/[id]/route.ts#errors -->
```ts
import { defineError } from "next-go-bridge/server";

const ErrLocked = defineError<{ lockedBy: string }>()("POST_LOCKED", 423);

export const PATCH = defineHandler({
  params: z.object({ id: z.string() }),
  body: z.object({ title: z.string().min(3).max(100) }),
  errors: [ErrLocked],
  handler: async function update({ params, body }) {
    if (params.id === "1") throw ErrLocked.new({ lockedBy: "Ann" }, "The post is locked");
    return { id: params.id, title: body.title };
  },
});
```

- `params`, `query`, `body`, and `form` take a schema from any Standard Schema library, such as Zod or Valibot. All are optional.
- **The handler must be a function with a name**, as above. An arrow function does not work, because the name is part of the call.
- Call `defineHandler` in the `route.ts` itself, and not through a function of your own. A handler that is only exported from another file is not in `api`.
- Values in `params` and `query` arrive as strings. Use `z.coerce.number<number>()` for a number. For a boolean, use `z.union([z.boolean(), z.stringbool()])`. Do not use `z.coerce.boolean()`, because it reads `"false"` as true.
- Name the fields of `query` and `form` that are lists: `arrays: ["tags"]`.
- **Put every schema that a form uses in a file next to the route**, such as `schema.ts`, and import it. The browser then checks the input before it sends it. A schema inside `route.ts`, as above, only runs on the server. The file must not import code or secrets of the server.
- Throw errors: `ErrNotFound.new("...")` for the code `NOT_FOUND`, `ErrUnauthorized.new("...")` for `UNAUTHORIZED`, and others from `next-go-bridge/server`. List only your own in `errors`.
- If the route is not for everyone, add `before: requireUser`, and get the user in the handler with `const user = await requireUser(request)`. The guard is made with `defineGuard`. It runs before the input is read, and once per request. Do not forget the `await`.
- The handler gets `request` for the HTTP request, and `res` for the status, headers, and cookies.

## Files and streams

Both have handlers of their own, so read `files.md` or `streaming.md` first. In Go, they are `*bridge.Upload` with a `form` tag, `bridge.File`, and `bridge.Stream`. In TypeScript, they are the `form` option with `z.file()`, `defineFile`, and `defineStream`.

## Call a route

The folders and the name of the handler give the name of the call. `[id]` and `(admin)` are left out, and `user-profile` becomes `userProfile`.

In a Client Component, `api` comes from `lib/api.client`. Call it in event handlers and effects, and not while rendering. Only `url` and the members for React Query and SWR work there:

<!-- source: shared/app/post-button.tsx -->
```tsx
"use client";

import { useState } from "react";
import { api } from "@/lib/api.client";

export function PostButton() {
  const [title, setTitle] = useState("Load");

  async function load() {
    const post = await api.posts.getById("42");
    setTitle(post.title);
  }

  return <button onClick={load}>{title}</button>;
}
```

In Server Components, Server Actions, and Route Handlers, it comes from `lib/api.server`. Put the component that calls it inside `<Suspense>`. Without it, `next build` fails in apps with Cache Components, which new apps have:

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

After a change, `router.refresh()` from `next/navigation` loads the Server Components again.

Path, query, and form fields are at the top level of the input, and a JSON body is in `body`:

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

The second argument has the options, such as request headers:

<!-- source: shared/examples/calls.ts#options -->
```ts
const controller = new AbortController();

await api.posts.getById("42", {
  signal: controller.signal,
  headers: { "X-Request-Id": crypto.randomUUID() },
});

await api.health.ping(undefined, { signal: controller.signal });
```

A call returns the data, or throws a `BridgeError`. With `safe`, it returns the error, and each code has its own type of `data`:

<!-- source: shared/examples/errors.ts#safe -->
```ts
const result = await api.posts.update.safe({ id, body: { title } });

if (result.ok) {
  return `Saved: ${result.data.title}`;
}
switch (result.error.code) {
  case "POST_LOCKED":
    return `Locked by ${result.error.data.lockedBy}`;
  case "VALIDATION_ERROR":
    return result.error.data.issues.map((issue) => issue.path).join(", "); // "body.title"
  default:
    return result.error.message;
}
```

In a form, `safe` is enough. In the browser, it checks the input first, and returns the same `VALIDATION_ERROR` without a request. Find the issue of a field by its `path`, such as `body.title`, and write your own text for it, because `message` is for developers.

If the app uses a form library, do not write a second schema. Pass `api.posts.update.schema({ message })` to `standardSchemaResolver` of React Hook Form, or to `validators.onChange` of TanStack Form. The values of the form are the whole input of the call, `{ id, body: { title } }`, and not only the body. Read `forms.md` first, because it shows how to handle numbers, files, and problems that only the server finds.

`safe` still throws a `TypeError` for an input that does not fit in a URL, such as `NaN` or an empty path parameter. Check values from `searchParams` before the call.

| Also | Result |
|---|---|
| `call.isError(error)` | Whether an error that you caught is from this call. Then use `switch (error.code)`, with a `default` |
| `call.isError(error, code)` | Whether it has this code |
| `call.withMeta(input)` | `{ data, status, headers }` |
| `call.validate(input)` | Checks the input without a request, for example while someone types. Only in the browser |
| `call.schema({ message })` | The same check as a Standard Schema, for form libraries. `message` returns the text for an issue. Only in the browser |
| `call.url(input)` | The URL of a `GET` route |
| `call.queryOptions(input)`, `call.queryKey(input)`, `call.swr(input)`, `call.mutationOptions()` | For React Query and SWR. Use `isTemporaryError` from `next-go-bridge/client` to decide about a retry |
| `call.stream(input)` | The chunks of a stream, for `for await` |

Do not write a type for the props of a component by hand. Use `InferOutput<typeof api.posts.getById>`, `InferInput`, and `InferError`, from `next-go-bridge/client`, or on the server from `next-go-bridge/client/server`.

## Rules

- **A route is a public URL.** If it is not for everyone, it needs a guard that checks who is calling. Use the one that the app has. Check in the handler whether the data belongs to the caller. A check in `proxy.ts` or in a page is not enough.
- A `GET` handler must not change data. next-bridge stops requests from other sites only for the other methods.
- Do not edit or commit `.next-bridge/`. Do not change `lib/api.client.ts` or `lib/api.server.ts` for a new route, because they already have all of them.
- The name of a handler is part of the API, and is used once per namespace. If you rename it, change its callers.
- Do not use `redirect()` in a handler that `api` calls. Send `UNAUTHORIZED`, and let the caller redirect.
- Calls on the server forward the cookies of the visitor and are not cached. A cache needs `forward: false`.
- Do not turn on `direct` unless you are asked to, and every route that is not for everyone has a guard.
- Next.js must use Turbopack. Do not add `--webpack`.
