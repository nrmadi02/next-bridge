# Changelog

next-bridge is published on npm as `next-go-bridge`.

## Unreleased

- Uploads: `*bridge.Upload` with a `form` tag in Go, and the `form` option in TypeScript
- Downloads: `bridge.File` and `defineFile`. The call returns `{ blob, filename, contentType }`
- In the generated types, a Go type called `File` or `Blob` now has the name of its package in front, such as `BlogFile`

- Validation in the browser: a call with an invalid input fails without a request, and `call.validate(input)` checks without sending. It uses the types and `validate` tags in Go, and the schemas that a `route.ts` imports from another file
- `next-go-bridge gen` and `next dev` print an info for a schema that is written in `route.ts`, because the browser cannot use it
- A field whose type is a named pointer, such as `type ItemPtr *Item`, is now optional in the generated types, as it is in Go
- Direct calls: with the new option `direct` of `createServerClient`, Server Components, Server Actions, and Route Handlers call `route.ts` handlers without HTTP. It is off by default. These calls skip `proxy.ts`, so read [Direct calls](docs/guide/direct-calls.md) before you turn it on

To turn on validation in the browser in an existing app, change `lib/api.client.ts` as shown in [Validation](docs/guide/validation.md#in-the-browser). See also [Uploads and downloads](docs/guide/files.md).

## 0.1.0-alpha.0

The first public version. The API can still change.

- Typed calls to Next.js Route Handlers in Go (`route.go`) and TypeScript (`route.ts`), from Client Components, Server Components, and Server Actions
- Validation on the server, with `validate` tags in Go and any Standard Schema library in TypeScript
- Typed errors with their own data
- Streaming with `bridge.Stream`, `defineStream`, and `for await`. If the caller stops, the handler stops too
- `next-go-bridge init` and `next-go-bridge gen`, and types that stay up to date in `next dev`
- Support for the Go language server in folders such as `[id]`

It needs Next.js 16.5, Node.js 22.12, and Go 1.26 for routes in Go. It is tested on macOS and Linux. Uploads, downloads, validation in the browser, and React Query are not available yet. Read the [limitations](docs/guide/limitations.md) before you use it.
