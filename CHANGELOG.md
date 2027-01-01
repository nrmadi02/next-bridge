# Changelog

next-bridge is published on npm as `next-go-bridge`.

## 1.1.0

The first stable version. The code of the package is the same as in 1.1.0-beta.7, so if you use that version, you do not have to change your code.

Routes in Go still depend on `experimental.goRoutes`, which Next.js can change in any release.

### New since 1.0.0

- [Guards](docs/guide/authentication.md#write-a-guard), which check the caller before the input is read, and [`next-go-bridge routes`](docs/guide/authentication.md#find-routes-without-a-guard), which finds the routes without one
- [`call.schema()`](docs/guide/forms.md) for form libraries, such as React Hook Form and TanStack Form
- [`next-go-bridge openapi`](docs/guide/openapi.md), which writes an OpenAPI 3.1 document of the routes in Go and TypeScript
- The option [`fetch`](docs/guide/calling-routes.md#one-function-for-all-requests) of `createClient`, the types [`InferInput`, `InferOutput`, and `InferError`](docs/guide/calling-routes.md#types-for-your-own-code), and [`onInternalError`](docs/guide/errors.md#send-them-to-another-service)
- Tested recipes for [refresh tokens](docs/guide/refresh-tokens.md) and for [deployment](docs/guide/deployment.md) with Docker, nginx, and Caddy
- A [skill for AI agents](docs/guide/ai-agents.md), and the guide as a part of the package

The versions below have the details.

### Update from 1.0.0 or a beta

1. Run `npm install next-go-bridge@latest`, and then `npx next-go-bridge init`.
2. If your version is older than 1.1.0-beta.4, read what [changed in it](#110-beta4). Most apps do not have to change their code.

## 1.1.0-beta.7

You do not have to change your code. The code of the package is the same as in 1.1.0-beta.6.

### Changed

- The README and the description of the package now say that next-go-bridge is for routes in Go and in TypeScript, not only for a move from TypeScript to Go
- The [skill for AI agents](docs/guide/ai-agents.md) tells them to check the guards with `next-go-bridge routes`
- The guide in the package has a page about [performance](docs/guide/performance.md), and [deployment](docs/guide/deployment.md) covers Caddy

## 1.1.0-beta.6

You do not have to change your code.

### Added

- [`next-go-bridge openapi`](docs/guide/openapi.md) writes an OpenAPI 3.1 document of all operations in Go and TypeScript, with their errors, forms, files, and streams. The document has the rules of Go `validate` tags that mean the same in JSON Schema, and your comments as descriptions. Routes in TypeScript need TypeScript 5.9, 6.0, or 7.1 or later for it
- Tested examples that show the document with [Swagger UI and Scalar](docs/guide/openapi.md#show-an-api-reference), only for users who are logged in

## 1.1.0-beta.5

You do not have to change your code.

### Added

- [`call.schema()`](docs/guide/forms.md) gives form libraries, such as React Hook Form and TanStack Form, the rules of a route in Go or TypeScript as a Standard Schema. It reports all problems at once, and with the option `message` you choose the texts for your users. It works only in the browser
- A page about [forms](docs/guide/forms.md), with tested examples for both libraries, for uploads, and for a form without a library

### Fixed

- A path parameter with half of a surrogate pair now throws a `TypeError` that names the parameter, like other values that do not fit in a URL. Before, it was a `URIError` without a name

## 1.1.0-beta.4

Most apps do not have to change their code. The exceptions are under "Changed". Version 1.1.0-beta.3 was never published, and its changes are part of this version.

### Added

- [Guards](docs/guide/authentication.md#write-a-guard), which check the caller before the input is read: `bridge.DefineGuard` and `bridge.Before` in Go, `defineGuard` and `before` in TypeScript. A caller without a session now gets a 401 for a wrong input too, and an upload from such a caller is not stored. The handler calls the same guard to get the user, without a second lookup
- [`onInternalError`](docs/guide/errors.md#send-them-to-another-service), to send internal errors of TypeScript routes to another service
- A tested recipe for [refresh tokens](docs/guide/refresh-tokens.md), in the browser and for Server Components
- [`next-go-bridge routes`](docs/guide/authentication.md#find-routes-without-a-guard) lists all operations with their guards. With `--json`, a script can fail in CI if a new route has none
- `call.isError(error)` without a code tells you if an error is from this call, and gives it the types of all codes. The new `error.operation` is the name of the call that failed
- The types [`InferInput`, `InferOutput`, and `InferError`](docs/guide/calling-routes.md#types-for-your-own-code), for example for the props of a component
- `isTemporaryError`, for the `retry` of React Query and the `shouldRetryOnError` of SWR
- The option [`fetch`](docs/guide/calling-routes.md#one-function-for-all-requests) of `createClient`, to add a header or to handle a 401 in one place
- A warning for a `Validate` method inside a Go request that next-bridge does not call
- A page about [testing](docs/guide/testing.md)
- The `Dockerfile` of the guide is now tested, with Debian and Alpine Linux, [behind nginx](docs/guide/deployment.md#behind-a-reverse-proxy)

### Changed

- If the caller leaves and a handler of `defineHandler` stops because of that, it is no longer logged as an internal error. Streams and files already worked like this
- In Go, an option that is wrapped in a conversion, such as `bridge.Option(bridge.WithErrors(ErrX))`, is now an error of the code generation. Before, its errors were missing in the types without a message
- Two route files for the same URL are now an error of next-bridge that names both files, such as `route.go` next to `route.ts`, or `x/[id]` next to `x/[slug]`. Next.js already fails for nearly all of them. The exception is `route.ts` next to `route.tsx`, where Next.js ignores one of the two
- In the log of internal errors in Go, `error` is now the error itself, and not its text. So a `slog` handler can use `errors.Is` and `errors.As`, and [send it to another service](docs/guide/errors.md#send-them-to-another-service). `slog.NewJSONHandler` writes an error that has `MarshalJSON` as that JSON
- `init` names the command that installs the skill for AI agents
- In rare cases, code that uses the types of the client needs a change: in your own mock of a call, the second parameter of `isError` must be optional, and a subclass of `BridgeError` cannot use the name `operation` for something else

### Fixed

- In Go, if the body of a download failed with an error whose `Error` method panics, nothing was written to the log

## 1.1.0-beta.2

You do not have to change your code.

### Added

- A [skill for AI agents](docs/guide/ai-agents.md), such as Claude Code, Codex, Antigravity, and opencode. Install it with `npx skills add nrmadi02/next-bridge`
- The guide is part of the package, in `node_modules/next-go-bridge/docs`, so that agents read the pages of the installed version

### Changed

- The guide has the commands for pnpm, Yarn, and Bun, and the tests cover a new app with each of them
- Messages that tell you to run `init` use the package manager that you use, such as `bunx next-go-bridge init`

### Fixed

- ESLint, as set up by `create-next-app`, reported errors in `.next-bridge/generated`
- With Yarn 2 or later and its default, Plug'n'Play, `init` said that the package was not installed. It now says that the app needs `nodeLinker: node-modules`, because Turbopack does not support Plug'n'Play

## 1.1.0-beta.1

The code of the package is the same as in 1.1.0-beta.0, so you do not have to change anything.

### Fixed

- The TypeScript upload example in the guide did not compile in a new Next.js app, because it needed a `lib` that the default `tsconfig.json` does not have. If you copied it, replace `form.file.stream()` with `Buffer.from(await form.file.arrayBuffer())`.

## 1.1.0-beta.0

next-bridge is in beta. Version 1.0.0 was called stable too early: it has not been used enough in real projects. The code of this version is the same as in 1.0.0, and only the README and the version number are different.

The API can still change before 1.1.0, which will be the first stable version. This file lists every change that breaks your code.

If you use 1.0.0, run `npm install next-go-bridge@beta`, and then `npx next-go-bridge init`.

## 1.0.0

Deprecated. Use 1.1.0-beta.0 instead, which has the same code.

Routes in Go depend on `experimental.goRoutes`, which Next.js can change in any release.

### Breaking changes since 0.1.0-alpha.0

- In the generated types, a Go type called `File` or `Blob` now has a prefix, such as `BlogFile`. If you import such a type from the generated files, change its name
- A field whose type is a named pointer, such as `type ItemPtr *Item`, is now optional in the generated types, as it is in Go
- The types `HandlerOptions` and `StreamOptions`, and explicit type arguments of `defineHandler` and `defineStream`, have a new parameter `F` for the form after `B`. Code without explicit type arguments does not change

### New

- **Uploads and downloads:** `*bridge.Upload` with a `form` tag and `bridge.File` in Go, the `form` option and `defineFile` in TypeScript. See [Uploads and downloads](docs/guide/files.md)
- **Validation in the browser:** a call with an invalid input fails without a request, and `call.validate(input)` checks without sending. It uses the types and `validate` tags in Go, and the schemas that a `route.ts` imports from another file. See [Validation](docs/guide/validation.md#in-the-browser)
- **Direct calls:** with the option `direct` of `createServerClient`, the server calls `route.ts` handlers without HTTP. It is off by default. These calls skip `proxy.ts`, so read [Direct calls](docs/guide/direct-calls.md) before you turn it on
- **React Query and SWR:** `queryOptions`, `queryKey`, `mutationOptions`, and `swr`. See [React Query and SWR](docs/guide/react-query-and-swr.md)
- New pages in the guide: [Authentication](docs/guide/authentication.md) and [Deployment](docs/guide/deployment.md)
- `next-go-bridge gen` and `next dev` print an info for a schema that is written in `route.ts`, because the browser cannot use it

### Update from the alpha

1. Run `npm install next-go-bridge@latest`, and then `npx next-go-bridge init`.
2. To turn on validation in the browser, change `lib/api.client.ts` as shown in [Validation](docs/guide/validation.md#in-the-browser). `init` does not change this file if it exists.
3. Run `npx next typegen` and `npx tsc --noEmit`, which report the callers that the breaking changes affect.

## 0.1.0-alpha.0

The first public version.

- Typed calls to Next.js Route Handlers in Go (`route.go`) and TypeScript (`route.ts`), from Client Components, Server Components, and Server Actions
- Validation on the server, with `validate` tags in Go and any Standard Schema library in TypeScript
- Typed errors with their own data
- Streaming with `bridge.Stream`, `defineStream`, and `for await`. If the caller stops, the handler stops too
- `next-go-bridge init` and `next-go-bridge gen`, and types that stay up to date in `next dev`
- Support for the Go language server in folders such as `[id]`

It needs Next.js 16.5, Node.js 22.12, and Go 1.26 for routes in Go. It is tested on macOS and Linux. Uploads, downloads, validation in the browser, and React Query are not available in it.
