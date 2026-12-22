# Changelog

next-bridge is published on npm as `next-go-bridge`.

## Unreleased

- Uploads: `*bridge.Upload` with a `form` tag in Go, and the `form` option in TypeScript
- Downloads: `bridge.File` and `defineFile`. The call returns `{ blob, filename, contentType }`
- In the generated types, a Go type called `File` or `Blob` now has the name of its package in front, such as `BlogFile`

See [Uploads and downloads](docs/guide/files.md).

## 0.1.0-alpha.0

The first public version. The API can still change.

- Typed calls to Next.js Route Handlers in Go (`route.go`) and TypeScript (`route.ts`), from Client Components, Server Components, and Server Actions
- Validation on the server, with `validate` tags in Go and any Standard Schema library in TypeScript
- Typed errors with their own data
- Streaming with `bridge.Stream`, `defineStream`, and `for await`. If the caller stops, the handler stops too
- `next-go-bridge init` and `next-go-bridge gen`, and types that stay up to date in `next dev`
- Support for the Go language server in folders such as `[id]`

It needs Next.js 16.5, Node.js 22.12, and Go 1.26 for routes in Go. It is tested on macOS and Linux. Uploads, downloads, validation in the browser, and React Query are not available yet. Read the [limitations](docs/guide/limitations.md) before you use it.
