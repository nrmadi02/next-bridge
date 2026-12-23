# Guide

| Page | What it covers |
|---|---|
| [Quick start](quick-start.md) | Install next-bridge, write a route, and call it |
| [Calling routes](calling-routes.md) | Input, options, the server client, cookies, caching, and `next build` |
| [Direct calls](direct-calls.md) | Call a `route.ts` from the server without HTTP, and what to check first |
| [Writing routes](writing-routes.md) | Folders and names, input, types, and responses, in Go and TypeScript |
| [Validation](validation.md) | Required fields, rules, rules across fields, and checks in the browser |
| [Errors](errors.md) | Your own typed errors, and the built-in ones |
| [Streaming](streaming.md) | Send a response in chunks, stop it, and handle its errors |
| [Uploads and downloads](files.md) | Receive files in a form, send a file, and the size limits |
| [Go and TypeScript](go-and-typescript.md) | What is the same in both languages, and what is not |
| [Limitations](limitations.md) | What does not work, and what is not tested |
| [Comparison with Morph](comparison-with-morph.md) | How next-bridge differs from a similar project |

The Go, TypeScript, and TSX examples in this guide are copies of the files in [`examples/docs`](../../examples/docs). CI compiles them and calls the routes.
