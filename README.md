<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.webp">
    <img src=".github/assets/banner-light.webp" alt="next-go-bridge. Go and TypeScript routes. One way to call them. The same route in Go and in TypeScript gives one typed call." width="100%">
  </picture>
</p>

<h1 align="center">next-go-bridge</h1>

<p align="center">
  <strong>Go and TypeScript routes. One way to call them.</strong><br>
  Call your Next.js Route Handlers as typed functions. Use Go, TypeScript, or both in one app.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/next-go-bridge"><img src="https://img.shields.io/npm/v/next-go-bridge?style=flat-square&label=npm&color=171715" alt="Version on npm"></a>
  <a href="https://github.com/nrmadi02/next-bridge/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/nrmadi02/next-bridge/ci.yml?branch=main&style=flat-square&label=CI&color=54865B" alt="CI status"></a>
  <a href="#requirements"><img src="https://img.shields.io/badge/Next.js-16.5%2B-171715?style=flat-square" alt="Next.js 16.5 or later"></a>
  <a href="#requirements"><img src="https://img.shields.io/badge/Go-1.26%2B-00ADD8?style=flat-square" alt="Go 1.26 or later"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-F5D76E?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://nrmadi.my.id/en/library/next-go-bridge">Website</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/guide/README.md">Guide</a> ·
  <a href="docs/guide/ai-agents.md">AI agents</a> ·
  <a href="docs/guide/comparison-with-morph.md">Comparison</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

---

Your handlers are the source of the types. Rename a JSON field in a Go struct:

```diff
 type Post struct {
     ID    string `json:"id"`
-    Title string `json:"title"`
+    Title string `json:"headline"`
 }
```

While `next dev` runs, the types follow, and TypeScript shows every caller that no longer fits:

```text
app/post-button.tsx(11,19): error TS2339: Property 'title' does not exist on type 'Post'.
```

There is no schema file to write, and no second copy of the types to maintain.

> [!NOTE]
> Routes in Go are still experimental in Next.js. Read the [project status](#project-status) before you use it in a real project.

## Features

- **The same in Go and TypeScript.** You write the route differently in each language. The call, the status codes, and the error format stay the same. One set of tests runs against both.
- **[Streaming](docs/guide/streaming.md).** Read the chunks of a handler with `for await`. If the caller stops, the handler stops too.
- **[Uploads and downloads](docs/guide/files.md).** Send and receive files with the same typed calls.
- **[Validation](docs/guide/validation.md), also in the browser.** The server checks every request, and the browser does not send an input that breaks a rule it knows. Use struct tags in Go, and Zod, Valibot, or any other [Standard Schema](https://standardschema.dev) library in TypeScript.
- **[Typed errors](docs/guide/errors.md).** Each error code has its own type of `data`.
- **[Guards](docs/guide/authentication.md).** Check who is calling before the input is read. The handler gets the user without a second lookup.
- **[React Query and SWR](docs/guide/react-query-and-swr.md).** Every `GET` call gives them the key, the function, and the types.
- **Client and server.** Call from Client Components, Server Components, and Server Actions. The server client forwards the cookies of the visitor, and can call a `route.ts` [without HTTP](docs/guide/direct-calls.md).
- **[Ready for AI agents](docs/guide/ai-agents.md).** A skill teaches Claude Code, Codex, Antigravity, opencode, and others how to use it.
- **One route at a time.** Handlers that do not use next-go-bridge keep working as before.

## Quick start

### 1. Install

Run this in your Next.js app, or use [pnpm, Yarn, or Bun](docs/guide/quick-start.md#1-install):

```bash
npm install next-go-bridge
npx next-go-bridge init
```

`init` sets up your config files, and creates `lib/api.client.ts` and `lib/api.server.ts`. If your app has a `src` folder, put `src/` in front of the paths below.

### 2. Write a route

In Go, in `app/api/posts/[id]/route.go`:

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

Or the same route in TypeScript, in `app/api/posts/[id]/route.ts`:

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

### 3. Call it

Start the app with `npm run dev`. The call is the same for both routes, here in a Client Component:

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

The [quick start in the guide](docs/guide/quick-start.md) explains each step, and shows a call in a Server Component.

## More than JSON

**Stream** an answer while the handler writes it:

<!-- source: shared/examples/streams.ts#read -->
```ts
for await (const chunk of api.chat.send.stream({ body: { prompt: "Tell me a story" } })) {
  answer += `${chunk.text} `;
}
```

**Upload** files next to the other fields of a form:

<!-- source: shared/examples/files.ts#upload -->
```ts
const document = await api.documents.upload({ title: "Contract", file, attachments: [scan] });
console.log(document.id, document.size);
```

**Handle errors** by their code. Each one has its own data:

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

The guide shows the handlers of these calls in both languages: [streaming](docs/guide/streaming.md), [files](docs/guide/files.md), and [errors](docs/guide/errors.md).

## How it works

```text
route.go ──┐                              ┌──▶ api.client.ts   in the browser
           ├──▶ .next-bridge/generated ───┤
route.ts ──┘    types and a manifest      └──▶ api.server.ts   on the server
```

1. **It reads your routes.** A small Go program reads the types in `route.go`, and `route.ts` is parsed without running it.
2. **It writes the types and a manifest.** This happens in `next dev`, in `next build`, and when you run `npx next-go-bridge gen`.
3. **`api` sends a normal HTTP request.** It finds the route in the manifest, and turns the response into data or a typed error.

The Go SDK is part of the npm package. `init` points `go.mod` to it, so both always have the same version.

## Requirements

| | Version |
|---|---|
| Next.js | 16.5 or later, before 17, with the App Router and Turbopack |
| Node.js | 22.12 or later |
| Go | 1.26 or later, only for routes in Go |
| Package manager | npm, pnpm, Yarn, or Bun. Yarn 2 and later need [one setting](docs/guide/quick-start.md#1-install) |
| Operating system | macOS or Linux. Windows is not tested |

## Documentation

The [website](https://nrmadi.my.id/en/library/next-go-bridge) shows how a change in a route updates the types in the code that calls it, and has a guide in [English](https://nrmadi.my.id/en/library/next-go-bridge/guide) and [Indonesian](https://nrmadi.my.id/library/next-go-bridge/guide). The pages below are in this repository:

| | Pages |
|---|---|
| **Start** | [Quick start](docs/guide/quick-start.md) · [Writing routes](docs/guide/writing-routes.md) · [Calling routes](docs/guide/calling-routes.md) · [AI agents](docs/guide/ai-agents.md) |
| **Build** | [Validation](docs/guide/validation.md) · [Forms](docs/guide/forms.md) · [Errors](docs/guide/errors.md) · [Authentication](docs/guide/authentication.md) · [Refresh tokens](docs/guide/refresh-tokens.md) · [Streaming](docs/guide/streaming.md) · [Uploads and downloads](docs/guide/files.md) · [React Query and SWR](docs/guide/react-query-and-swr.md) · [Direct calls](docs/guide/direct-calls.md) · [OpenAPI](docs/guide/openapi.md) |
| **Ship** | [Testing](docs/guide/testing.md) · [Deployment](docs/guide/deployment.md) · [Limitations](docs/guide/limitations.md) |
| **Decide** | [Go and TypeScript](docs/guide/go-and-typescript.md) · [Comparison with Morph](docs/guide/comparison-with-morph.md) |

## Project status

- **Version 1.1 is the first stable version.** A change that breaks your code now waits for the next major version, unless a change of Go routes in Next.js makes it necessary earlier. The [changelog](CHANGELOG.md) lists every such change.
- **Routes in Go are experimental in Next.js.** They need `experimental.goRoutes`, which Next.js can change in any release. Routes in TypeScript do not depend on it.
- **Next steps:** use it in real projects, follow the changes of Go routes in Next.js, and test managed platforms and more browsers.
- **Not planned at the moment:** general middleware, and WebSockets. If you need one of them, please [open an issue](https://github.com/nrmadi02/next-bridge/issues).

The [limitations](docs/guide/limitations.md) list what does not work, and what is not tested.

## Contributing and security

Bug reports, ideas, and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to set up the repository and run the tests.

Please do not describe a vulnerability in a public issue. Open an issue that only asks for a private way to report it.

## License

[MIT](LICENSE). The editor support for Go contains code from [Morph](https://github.com/morphtools/morph), see [THIRD_PARTY_NOTICES](packages/next-bridge/go-scanner/THIRD_PARTY_NOTICES).
