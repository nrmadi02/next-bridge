# Quick start

You need a Next.js app, version 16.5 or later, with the App Router and Turbopack, and Node.js 22.12 or later. For routes in Go, you also need [Go](https://go.dev/dl) 1.26 or later. You do not need Go for routes in TypeScript.

> [!NOTE]
> Routes in Go are [experimental in Next.js](limitations.md#nextjs). Routes in TypeScript are not.

## 1. Install

In the folder of your app:

```bash
npm install next-go-bridge@beta
npx next-go-bridge init
```

Or with another package manager:

| | Install | Set up |
|---|---|---|
| pnpm | `pnpm add next-go-bridge@beta` | `pnpm exec next-go-bridge init` |
| Yarn | `yarn add next-go-bridge@beta` | `yarn next-go-bridge init` |
| Bun | `bun add next-go-bridge@beta` | `bunx next-go-bridge init` |

This guide uses npm. In its other commands, replace `npx` in the same way, and `npm run` with `pnpm run`, `yarn run`, or `bun run`.

> [!IMPORTANT]
> Yarn 2 and later need the line `nodeLinker: node-modules` in `.yarnrc.yml`. After you add it, run `yarn install`. Next.js with Turbopack does not work with [their default, Plug'n'Play](limitations.md#setup-and-build).

`init` changes these files, and prints what it did. You can run it again at any time.

| File | Change |
|---|---|
| `next.config` | Wraps your config in `withNextBridge`. With Go, also sets `experimental.goRoutes` |
| `tsconfig.json`, `.gitignore` | Adds the generated files in `.next-bridge/` |
| `lib/api.client.ts`, `lib/api.server.ts` | New. They export `api` for the browser and for the server |
| `go.mod`, `go.sum` | Only with Go. They list the Go modules of your app |
| `.vscode/` | Only with Go. Makes the Go language server understand folders such as `[id]` |

If `init` does not recognize the form of your `next.config`, it prints the change that you have to make. `withNextBridge` must be the outermost wrapper.

Commit the changed files.

The paths in this guide are for an app with an `app` folder in its root. If your app has a `src` folder, put `src/` in front of `app` and `lib`. The imports stay the same.

## 2. Write a route

Choose one of the two languages. A folder can have a `route.go` or a `route.ts`, not both.

In Go, create `app/api/posts/[id]/route.go`:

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

- `GetReq` is the input. `path:"id"` takes the value from the `[id]` folder.
- `Post` is the result. The `json` tags are the names that the caller sees.
- `getById` does the work. It returns the result and an error, which is `nil` if all is well.
- `GET` is the function that Next.js calls. It only connects `getById` to the request.

Or in TypeScript, create `app/api/posts/[id]/route.ts`. This example uses Zod, which you install with `npm install zod`:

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

The folder and the name of the handler function become the call: `api.posts.getById`.

## 3. Call it

Start the app. While it runs, next-bridge updates the types when you save a route:

```bash
npm run dev
```

In a Client Component, for example `app/post-button.tsx`:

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

In a Server Component, for example `app/posts/page.tsx`:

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

`post` has the type `{ id: string; title: string }`. The names come from the `json` tags. If you change `json:"title"` in Go to another name, TypeScript reports an error in both components. If you only rename `Title`, callers do not notice.

## Next steps

- [Calling routes](calling-routes.md) and [Writing routes](writing-routes.md)
- [Authentication](authentication.md)
- [React Query and SWR](react-query-and-swr.md), and [Streaming](streaming.md)
- [Testing](testing.md)
- [AI agents](ai-agents.md), if you use one to write code
- [Deployment](deployment.md)
- [Limitations](limitations.md), before you use next-bridge in a real project
