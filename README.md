# next-bridge

[![CI](https://github.com/nrmadi02/next-bridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/nrmadi02/next-bridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Call Next.js Route Handlers as typed TypeScript functions, whether they are written in Go (`route.go`) or TypeScript (`route.ts`).

<!-- source: shared/examples/quick.ts#call -->
```ts
const post = await api.posts.getById("42");
//    ^? { id: string; title: string }
```

The types come from your handlers. Both languages follow the same contract, so you can move an endpoint from TypeScript to Go, or back, without changing the code that calls it.

> [!WARNING]
> **next-bridge is in beta.** The API can still change before version 1.1.
>
> **Routes in Go are experimental in Next.js.** They need `experimental.goRoutes`, which Next.js can change in any release. Routes in TypeScript do not depend on it. Read the [limitations](docs/guide/limitations.md) before you use next-bridge in a real project.

## Features

- **Two languages, one contract.** Go and TypeScript routes have the same calls, status codes, and error format. One set of tests runs against both.
- **Types without a schema file.** Rename the `json` tag of a field in a Go struct, and TypeScript reports every caller that breaks.
- **Streaming.** Read the chunks of a Go or TypeScript handler with `for await`. If the caller stops, the handler stops too.
- **Files.** Upload files in a form, and download them, with the same types as other calls.
- **Validation, also in the browser.** The server checks every request, and the browser does not send an input that breaks a rule it knows. Use struct tags from [go-playground/validator](https://github.com/go-playground/validator) in Go, and any [Standard Schema](https://standardschema.dev) library in TypeScript, such as Zod or Valibot.
- **Typed errors.** Each error code has its own type of `data`.
- **React Query and SWR.** If you use one of them, every `GET` call gives it the key, the function, and the types.
- **Works in Client Components, Server Components, and Server Actions.** On the server, the cookies of the visitor are forwarded, and a `route.ts` can be called without HTTP.
- **Ready for AI agents.** A [skill](docs/guide/ai-agents.md) teaches Claude Code, Codex, Antigravity, opencode, and others how to use it.
- **Gradual adoption.** Handlers that do not use next-bridge keep working as before.

## Requirements

| | Version |
|---|---|
| Next.js | 16.5 or later, before 17, with the App Router and Turbopack |
| Node.js | 22.12 or later |
| Go | 1.26 or later, only for routes in Go |
| Package manager | npm, pnpm, Yarn, or Bun. Yarn 2 and later need [one setting](docs/guide/quick-start.md#1-install) |
| Operating system | macOS or Linux. Windows is not tested |

## Quick start

Run this in your Next.js app:

```bash
npm install next-go-bridge@beta
npx next-go-bridge init
```

The guide has [the commands for pnpm, Yarn, and Bun](docs/guide/quick-start.md#1-install).

`init` sets up your config files, and creates `lib/api.client.ts` and `lib/api.server.ts`. You can run it again at any time. If your app has a `src` folder, put `src/` in front of the paths below.

Write a route in Go, in `app/api/posts/[id]/route.go`:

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

Or the same route in TypeScript, in `app/api/posts/[id]/route.ts`, here with Zod:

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

Start the app with its `dev` script, such as `npm run dev`. While it runs, it keeps the types up to date. Then call the route, here in a Client Component:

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

## Streaming

This handler of `app/api/chat/route.go` sends chunks with `emit`:

<!-- source: go/app/api/chat/route.go#handler -->
```go
// Sends the prompt back, one word at a time.
func send(ctx context.Context, req ChatReq, emit bridge.Emitter[ChatChunk]) error {
	for _, word := range strings.Fields(req.Body.Prompt) {
		if word == "secret" {
			return ErrFiltered.New(FilteredData{Word: word}, "The answer was stopped by a filter")
		}
		if err := emit(ChatChunk{Text: word}); err != nil {
			return err
		}
		select {
		case <-time.After(100 * time.Millisecond):
		case <-ctx.Done(): // the client is gone
			return ctx.Err()
		}
	}
	return nil
}
```

The caller reads them:

<!-- source: shared/examples/streams.ts#read -->
```ts
for await (const chunk of api.chat.send.stream({ body: { prompt: "Tell me a story" } })) {
  answer += `${chunk.text} `;
}
```

[Streaming](docs/guide/streaming.md) has the whole route, the same one in TypeScript, and a React component with a stop button.

## Guide

- [Calling routes](docs/guide/calling-routes.md): input, options, cookies, caching, and `next build`
- [Direct calls](docs/guide/direct-calls.md): call a `route.ts` from the server without HTTP, and what to check first
- [Writing routes](docs/guide/writing-routes.md): names, input, types, and responses
- [Validation](docs/guide/validation.md) and [errors](docs/guide/errors.md)
- [Authentication](docs/guide/authentication.md): check who is calling, and why `proxy.ts` is not enough
- [React Query and SWR](docs/guide/react-query-and-swr.md)
- [Streaming](docs/guide/streaming.md)
- [Uploads and downloads](docs/guide/files.md)
- [Go and TypeScript](docs/guide/go-and-typescript.md): what is the same, what is not, and how to move a route
- [Deployment](docs/guide/deployment.md): standalone builds, Docker, Go versions, and security fixes
- [AI agents](docs/guide/ai-agents.md): teach your coding agent how to use next-bridge
- [Limitations](docs/guide/limitations.md): read this before you use next-bridge in a real project
- [Comparison with Morph](docs/guide/comparison-with-morph.md)

## How it works

1. next-bridge reads your route files. A small Go program reads the types in `route.go`, and `route.ts` is parsed without running it.
2. It writes types and a manifest to `.next-bridge/generated`. This happens in `next dev`, in `next build`, and when you run `npx next-go-bridge gen`.
3. `api` uses the manifest to send a normal HTTP request, and turns the response into data or a typed error. On the server, it can also [call a `route.ts` directly](docs/guide/direct-calls.md), if you turn that on.

The Go SDK is part of the npm package. `init` points `go.mod` to it, so both always have the same version.

## Roadmap

The beta has everything that is planned for version 1.1, the first stable version. Until then, the next steps are to use it in real projects, to follow the changes of Go routes in Next.js, and to test more places to run: containers, reverse proxies, managed platforms, and other browsers. Middleware, OpenAPI, and WebSockets are not planned at the moment. If you need one of them, please [open an issue](https://github.com/nrmadi02/next-bridge/issues).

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
| `pnpm test:docs` | Checks the code blocks and links of the docs, and runs [their examples](examples/docs) |
| `pnpm test:fresh-app` | Installs the package in a new Next.js app and uses it, with npm, pnpm, Yarn, and Bun |
| `pnpm vuln:go` | Checks the Go modules for known vulnerabilities |

| Folder | Contents |
|---|---|
| [`packages/next-bridge/src`](packages/next-bridge/src) | Client, TypeScript SDK, code generator, and CLI |
| [`packages/next-bridge/go`](packages/next-bridge/go) | Go SDK |
| [`packages/next-bridge/go-scanner`](packages/next-bridge/go-scanner) | Program that reads `route.go` |
| [`packages/next-bridge/skills`](packages/next-bridge/skills) | Skill for AI agents |
| [`examples/demo`](examples/demo) | Demo app and contract tests |
| [`examples/docs`](examples/docs) | The code in this file, in the [guide](docs/guide/README.md), and in the skill. After a change, run `pnpm check:docs --write` |

## Security

Please do not describe a vulnerability in a public issue. Open an issue that only asks for a private way to report it.

## License

[MIT](LICENSE). The editor support for Go contains code from [Morph](https://github.com/morphtools/morph), see [THIRD_PARTY_NOTICES](packages/next-bridge/go-scanner/THIRD_PARTY_NOTICES).
