# next-bridge

[![CI](https://github.com/nrmadi02/next-bridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/nrmadi02/next-bridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Call Next.js Route Handlers as typed TypeScript functions, whether they are written in Go (`route.go`) or TypeScript (`route.ts`).

```ts
const post = await api.posts.getById("42");
//    ^? { id: string; title: string }
```

The types come from your handlers. Both languages follow the same contract, so you can move an endpoint from TypeScript to Go, or back, without changing the code that calls it.

> [!WARNING]
> next-bridge is in early development and not on npm yet. The API can still change. It builds on `experimental.goRoutes`, which Next.js can change in any release.

## Contents

- [Features](#features)
- [Requirements](#requirements)
- [Getting started](#getting-started)
- [Usage](#usage)
- [How it works](#how-it-works)
- [Limitations](#limitations)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [Security](#security)
- [License](#license)

## Features

- **Two languages, one contract.** Go and TypeScript routes have the same calls, status codes, and error format. One set of tests runs against both.
- **Types without a schema file.** Rename a field in a Go struct, and TypeScript reports every caller that breaks.
- **Validation on the server.** Struct tags from [go-playground/validator](https://github.com/go-playground/validator) in Go, and any [Standard Schema](https://standardschema.dev) library in TypeScript, such as Zod or Valibot.
- **Typed errors.** Each error code has its own type of `data`.
- **Works in Client Components, Server Components, and Server Actions.** On the server, the cookies of the visitor are forwarded.
- **Gradual adoption.** Handlers that do not use next-bridge keep working as before.

## Requirements

| | Version |
|---|---|
| Next.js | 16.5 or later, before 17, with the App Router and Turbopack |
| Node.js | 22.12 or later |
| Go | 1.26 or later, only for routes in Go |
| Operating system | macOS or Linux. Windows is not tested |

## Getting started

### 1. Install

Until the first release, build the package from source:

```bash
git clone https://github.com/nrmadi02/next-bridge.git
cd next-bridge
pnpm install
pnpm build
pnpm --filter next-bridge pack --pack-destination "$PWD"
```

Then install it in your Next.js app, with the path to the file that you just created:

```bash
npm install ../next-bridge/next-bridge-0.0.0.tgz
npx next-bridge init
```

`init` sets up `next.config`, `tsconfig.json`, `.gitignore`, `go.mod`, and the editor support for Go. It also creates `lib/api.client.ts` and `lib/api.server.ts`. You can run it again at any time.

### 2. Write a route

In Go:

```go
// app/api/posts/[id]/route.go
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
	return Post{ID: req.ID, Title: "Hello from Go"}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(getById)(w, r)
}
```

Or the same route in TypeScript, here with Zod:

```ts
// app/api/posts/[id]/route.ts
import { defineHandler } from "next-bridge/server";
import { z } from "zod";

export const GET = defineHandler({
  params: z.object({ id: z.string().max(20) }),
  handler: async function getById({ params }) {
    return { id: params.id, title: "Hello from TypeScript" };
  },
});
```

The folder and the name of the handler function become the call: `api.posts.getById`.

### 3. Call it

Start `next dev`, which keeps the types up to date while you edit. In a Client Component:

```tsx
// app/post-button.tsx
"use client";

import { useState } from "react";
import { api } from "@/lib/api.client";

export function PostButton() {
  const [title, setTitle] = useState("Load");
  return <button onClick={async () => setTitle((await api.posts.getById("42")).title)}>{title}</button>;
}
```

In a Server Component:

```tsx
// app/posts/page.tsx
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

## Usage

### Input

Path and query parameters are at the top level, and a JSON body is in `body`:

```ts
await api.posts.update({ id: "42", body: { title: "New title" } });
```

If the only required input is one path parameter, you can pass just its value, as in `getById("42")`.

### Errors

A call throws a `BridgeError`. Use `.safe()` to get it as a value instead:

```ts
const result = await api.posts.update.safe({ id: "42", body: { title: "New title" } });

if (result.ok) {
  console.log(result.data.title);
} else if (result.error.code === "POST_LOCKED") {
  console.log(result.error.data.lockedBy);
} else if (result.error.code === "VALIDATION_ERROR") {
  console.log(result.error.data.issues); // [{ path: "body.title", message: "..." }]
}
```

Define your own errors next to the handler. In Go:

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

In TypeScript:

```ts
import { defineError, defineHandler } from "next-bridge/server";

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

The details of any other error are only sent to the caller in development.

### Other members of a call

| Member | Result |
|---|---|
| `call.safe(input)` | `{ ok: true, data }` or `{ ok: false, error }` |
| `call.withMeta(input)` | `{ data, status, headers }` |
| `call.isError(error, code)` | Whether a caught error has this code |
| `call.url(input)` | The relative URL of a `GET` route |

The second argument of a call takes `signal` and `headers`. On the server it also takes `forward`, `cache`, and `next`.

The [demo app](examples/demo) has the same endpoints in Go and TypeScript, and calls them in every supported way.

## How it works

1. next-bridge reads your route files. A small Go program reads the types in `route.go`, and `route.ts` is parsed without running it.
2. It writes types and a manifest to `.next-bridge/generated`. This happens in `next dev`, in `next build`, and when you run `npx next-bridge gen`.
3. `api` uses the manifest to send a normal HTTP request, and turns the response into data or a typed error.

The Go SDK is part of the npm package. `init` points `go.mod` to it, so both always have the same version.

## Limitations

- The name of a handler function is part of your API. Renaming it breaks its callers.
- `go mod tidy` fails in apps with dynamic folders, such as `[id]`. Use `go get` instead.
- Build the app on the operating system and architecture on which it runs, because Next.js compiles the Go routes during the build.
- `GET` handlers must not change data. Only the other methods are protected against requests from other sites.
- `route.js` and custom `pageExtensions` are not supported.

## Roadmap

- [x] JSON routes, validation, and typed errors
- [x] `init`, automatic types in `next dev`, and editor support for Go
- [ ] Streaming, and the first alpha release
- [ ] File uploads and downloads
- [ ] Validation in the browser, before a request is sent
- [ ] Direct calls from Server Components to `route.ts`, without HTTP
- [ ] React Query and SWR

## Contributing

Bug reports, ideas, and pull requests are welcome. For a larger change, please [open an issue](https://github.com/nrmadi02/next-bridge/issues) first.

To work on next-bridge you need Node.js 22.18 or later, pnpm 10, and Go 1.26 or later.

```bash
pnpm install
pnpm build
```

| Command | What it does |
|---|---|
| `pnpm test` | Runs the TypeScript tests |
| `pnpm typecheck` | Runs `tsc`, including the tests of the types |
| `pnpm test:go` | Runs `go vet` and the Go tests |
| `pnpm --filter demo test` | Runs the same tests against the Go and TypeScript routes of the demo app |
| `pnpm test:fresh-app` | Installs the package in a new Next.js app and uses it |
| `pnpm vuln:go` | Checks the Go modules for known vulnerabilities |

| Folder | Contents |
|---|---|
| [`packages/next-bridge/src`](packages/next-bridge/src) | Client, TypeScript SDK, code generator, and CLI |
| [`packages/next-bridge/go`](packages/next-bridge/go) | Go SDK |
| [`packages/next-bridge/go-scanner`](packages/next-bridge/go-scanner) | Program that reads `route.go` |
| [`examples/demo`](examples/demo) | Demo app and contract tests |

## Security

Please do not describe a vulnerability in a public issue. Open an issue that only asks for a private way to report it.

## License

[MIT](LICENSE). The editor support for Go contains code from [Morph](https://github.com/morphtools/morph), see [THIRD_PARTY_NOTICES](packages/next-bridge/go-scanner/THIRD_PARTY_NOTICES).
