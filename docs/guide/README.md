# Guide

| Page | What it covers |
|---|---|
| [Quick start](quick-start.md) | Install next-bridge, write a route, and call it |
| [Calling routes](calling-routes.md) | Input, options, the server client, cookies, caching, and `next build` |
| [Direct calls](direct-calls.md) | Call a `route.ts` from the server without HTTP, and what to check first |
| [Writing routes](writing-routes.md) | Folders and names, input, types, and responses, in Go and TypeScript |
| [Validation](validation.md) | Required fields, rules, rules across fields, and checks in the browser |
| [Forms](forms.md) | Use the rules of a route in React Hook Form, TanStack Form, or a form without a library |
| [Errors](errors.md) | Your own typed errors, the built-in ones, and how to send errors to another service |
| [Authentication](authentication.md) | Check who is calling before the input is read, log in and out, and why `proxy.ts` is not enough |
| [Refresh tokens](refresh-tokens.md) | Renew tokens that expire after some minutes, in the browser and for Server Components |
| [React Query and SWR](react-query-and-swr.md) | Keys, changes, data from the server, errors, and retries |
| [Streaming](streaming.md) | Send a response in chunks, stop it, and handle its errors |
| [Uploads and downloads](files.md) | Receive files in a form, send a file, and the size limits |
| [Testing](testing.md) | Test a handler without a server, and code that calls a route |
| [Go and TypeScript](go-and-typescript.md) | What is the same in both languages, what is not, and how to move a route |
| [OpenAPI](openapi.md) | Describe your routes for an API reference with Swagger UI or Scalar, and for clients in other languages |
| [Deployment](deployment.md) | Build and run the app on your own server, Go versions, and security fixes |
| [Performance](performance.md) | What next-bridge adds to the time of a request |
| [AI agents](ai-agents.md) | Teach Claude Code, Codex, Antigravity, opencode, and others how to use next-bridge |
| [Limitations](limitations.md) | What does not work, and what is not tested |
| [Comparison with Morph](comparison-with-morph.md) | How next-bridge differs from a similar project |

The Go, TypeScript, and TSX examples in this guide are copies of the files in [`examples/docs`](../../examples/docs). CI compiles them and calls the routes.
