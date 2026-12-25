# Limitations

Read this page before you use next-bridge in a real project. next-bridge is in beta, so its API can still change before version 1.1.

> [!IMPORTANT]
> **Routes in Go are experimental in Next.js.** They need `experimental.goRoutes`, and Next.js can change them in any release, also in a way that next-bridge has to follow first. Routes in TypeScript use only stable parts of Next.js.

## Not available

- General middleware, such as code that runs after a handler, and a guard for all routes at once. A [guard](authentication.md#write-a-guard) runs before the input is read, and each route names its own
- WebSockets
- Requests for a part of a file, and streams that go on after a lost connection
- The Pages Router, and webpack

## Not tested

| | Tested | Not tested |
|---|---|---|
| Systems | macOS and Ubuntu. Containers with Debian and Alpine Linux, on amd64 | Windows. Containers on arm64 |
| Hosting | `next start`, and `output: "standalone"`. In a container, [behind](deployment.md#behind-a-reverse-proxy) nginx 1.30 with HTTP, and Caddy 2.11 with HTTPS | Vercel and other managed platforms. Other reverse proxies, and HTTP/3 |
| React Query and SWR | React Query 5.108 and SWR 2.5 | Older versions |
| Form libraries | React Hook Form 7.93 with `@hookform/resolvers` 7.0, and TanStack Form 1.33 | Other versions and libraries |
| [API reference](openapi.md#show-an-api-reference) | Swagger UI 5.36 and Scalar 1.88 | Other versions and tools |
| [Client generators](openapi.md#clients-in-other-languages) | `openapi-typescript` 7.13 and `oapi-codegen` 2.9 | Other versions and generators |
| [Speed](performance.md) | Small JSON requests, on one machine | Real apps under load, large bodies, and streams |
| Browsers | Chromium | Firefox and Safari |
| Editors | The Go language server, through its protocol | The Go extension of VS Code itself |

## Next.js

- Go routes only work with Turbopack.
- `route.js` and custom `pageExtensions` are not supported.
- `next-go-bridge` needs Next.js 16.5 or later, before 17.

## Names and types

- The name of a handler function is part of your API. If you rename it, its callers break.
- The names of all your routes are in the JavaScript that the browser downloads. Do not put a secret in a name.
- A `route.ts` must call `defineHandler`, `defineStream`, or `defineFile` itself. A route does not appear in `api` if the file only exports a handler from another file (`export { GET } from "./handlers"`), or uses `defineHandler` through a function of your own.
- Only one route file can serve a URL. next-bridge reports two files with the same URL as `duplicate-route`, but not in these cases:
  - `route.js` next to a `route.go` or `route.ts`, and `x/route.ts` together with `x/[[...id]]/route.ts`. Next.js rejects both.
  - `x/[id]/a` together with `x/[slug]/b`. `next build` accepts it, but `next dev` stops. Use the same name for the parameter.
- If two TypeScript handlers call each other through `api` and return the result, TypeScript reports a circular type. Write the return type of one of them.

## Requests

- A `GET` handler must not change data. Requests from other sites are only stopped for the other methods.
- `redirect()` in a `route.ts` [does not move the visitor](errors.md#redirects) to another page if the route is called with `api`. The caller has to redirect.
- Cookie values must be [safe in a URL](calling-routes.md#cookies-and-headers).
- There is no login in next-bridge. [Check the caller](authentication.md) in every route that is not for everyone. A check in `proxy.ts` [is not enough](authentication.md#proxyts-is-not-enough).
- With Cache Components, Next.js can run a `GET` handler in TypeScript that reads nothing from the request during the build, and store its result. The same is true for files. Call `await connection()` to prevent it.
- With a `proxy.ts` that matches the route, a body [stops at 10 MB](files.md#size-limits), also if you raised the limit of the route.
- Go and TypeScript have small [differences](go-and-typescript.md#differences).

## Direct calls

- [Direct calls](direct-calls.md) skip `proxy.ts`, and the `redirects`, `rewrites`, and `headers` of your Next.js config. Every handler must check by itself who may call it.
- Every page that uses them has the code of all your `route.ts` files in its server bundle.
- They only work for `route.ts`. Calls to a `route.go`, and [some others](direct-calls.md#calls-that-still-use-http), still use HTTP.
- A few things [differ from HTTP](direct-calls.md#differences-from-http).

## Validation in Go

- `Validate()` runs only on the request struct. It does not run on the type of `Body`, or on a struct inside it. next-bridge warns about such a method with `uncalled-validate-method`, but not if the request has a `Validate()` itself or gets one from an embedded struct.
- `validate` tags on the items of a list or map run only if the field has `dive`.
- If the key of a map contains `][` or a control character, or if its type has a `String()` or `Error()` method, the `path` of a broken rule can be different from the key.

## Validation in the browser

- Some rules [run only on the server](validation.md#rules-from-go), so a call that passes in the browser can still fail with a `VALIDATION_ERROR`.
- If a query has a name such as `__proto__`, `constructor`, or `toString`, or one that starts with `nxtP` or `nxtI`, only the server checks the call. Next.js can lose values of such a query.
- A schema in TypeScript runs with the clock and the time zone of the visitor. See [Schemas in TypeScript](validation.md#schemas-in-typescript).
- A schema in TypeScript that checks the name or the type of a file can give another result in the browser. The server changes `%22` in a name to `"`, and removes spaces around the type.
- The files with your schemas are part of the browser bundle. They must not contain secrets.
- A page that was opened before a deployment still has the old rules. If you relax a rule, that page keeps rejecting the input until it is loaded again.
- The rules are written for the version of `go-playground/validator` that next-bridge requires. If your `go.mod` has a newer one, its rules may differ.

## Forms

- [`call.schema()`](forms.md) checks the input of a call. There is no schema for its result, and none on the server.
- A field that is only in the form, and not in the input of the route, is a [type error](forms.md#good-to-know). Keep it outside the form library.
- With pnpm, React Hook Form needs `@standard-schema/spec` in your app. Without it, the input in `handleSubmit` has the type `unknown`.
- If the key of a map contains a dot, its problem does not appear at the right field.

## Streaming

- The first chunk must come before the timeout of a proxy. The [signs of life](streaming.md#timeouts-and-proxies) start after it.
- In TypeScript, `finally` runs only after the current `await` has ended. [Pass `signal`](streaming.md#stop-work-on-the-server) to slow operations.
- `dynamic = "force-static"` [freezes](streaming.md#static-streams) a `GET` stream in TypeScript during the build.
- There is no reconnect and no resume.
- When `next start` is asked to stop, it waits for open streams, and their handlers are not told. Your platform may stop the server by force after a while.
- In Go, if a caller other than next-bridge sends a body that the route does not read, the handler only notices that the caller left after its first chunk.
- In Go, a panic in a goroutine that you start yourself [ends the Go program](errors.md#other-errors) with all its requests.

## React Query and SWR

- They work with routes that return JSON, and not with streams and files.
- The options of a call, such as `headers`, and the user are [not part of the key](react-query-and-swr.md#keys).
- Both repeat a query after every error, also a `VALIDATION_ERROR`, [unless you change it](react-query-and-swr.md#retries).
- Data from the server is loaded again in the browser, unless you set an option in [React Query](react-query-and-swr.md#load-on-the-server-first) or [SWR](react-query-and-swr.md#load-on-the-server-first-1).
- SWR does not cancel the request of a component that is gone.

## Files

- Forms must be `multipart/form-data`. That is what `api` sends, but not what an HTML form sends without `enctype`.
- In TypeScript, a form is in memory as a whole. Go also limits a form to 1,000 parts, and to 10 MB of text.
- Line breaks in the text fields of a form arrive as `\r\n`. Browsers and Node.js change them when they send the form.
- Go and TypeScript can read a form differently if neither a browser nor `api` wrote it. For example, only Go accepts lines that end with `\n` instead of `\r\n`.
- If a reverse proxy uses HTTP/1.0 to reach Next.js, a broken download [looks complete](files.md#when-a-download-fails).
- There is no progress of uploads, and a failed download cannot be resumed.
- A Server Component cannot pass a `Blob` to a Client Component.

## OpenAPI

- The [document](openapi.md) is only updated when you run the command.
- It has no rules of schemas in TypeScript, and only [some rules from Go](openapi.md#what-is-in-it).
- It cannot describe a [catch-all folder](openapi.md#limitations) correctly, and does not say how to log in.
- It has all operations that use next-bridge. You cannot leave some out.
- TypeScript 7.0 does not work with it.

## Setup and build

- Yarn 2 and later need `nodeLinker: node-modules` in `.yarnrc.yml`. With their default, Plug'n'Play, and with the `pnpm` linker of Yarn, Turbopack in Next.js 16.5.3 cannot build an app, with or without next-bridge. Next.js [does not plan](https://nextjs.org/docs/app/api-reference/turbopack) to support Plug'n'Play there.
- `go mod tidy` fails in an app with a folder such as `[id]`, because that is not a valid Go import path. Use `go get`. `go vet ./...`, `go list ./...`, and `go test ./...` fail too, and so does `go test` with the path of such a folder. [Pass the files](testing.md) to `go test` instead.
- With Cache Components, which `create-next-app` 16.5.3 turns on, a call in a Server Component must be inside [`<Suspense>`](calling-routes.md#suspense).
- In a new clone, run `npx next typegen` before `npx tsc --noEmit`. It also generates the types of next-bridge. `npx next-go-bridge gen` alone does not create the types of Next.js, such as `LayoutProps`.
- In `next dev`, each `route.go` is a process of its own, so routes in Go do not share variables. In production, they do.
- `next dev` and `next build` use the same folder, `.next-bridge/generated`. If their `basePath` differs, a build changes the URLs of a running `next dev`, until you save a route.
- Next.js does not support a Go `replace` that points outside `turbopack.root`, or a `go.work` file.
- If two apps share one `go.mod`, but pnpm gives them different copies of next-bridge, each changes the path in `go.mod` to its own copy.
- If your app has a `vendor` folder, run `go mod vendor` again after `init`. Otherwise `go build` fails.

## Deployment

[Deployment](deployment.md) explains these points:

- `next build` compiles the Go routes for the system and the processor of the build machine. Build a Linux image on Linux, with the same processor type as the server.
- The compiled program contains the Go standard library. After a security patch of Go, build and deploy again.
- Keep the permission of the compiled program to run when you copy the files, also with `output: "standalone"`.
- If the app does not listen on `127.0.0.1`, calls from the server need `NEXT_BRIDGE_URL`.
- If your computer and a container use the same app folder, each deletes the compiled Go scanner of the other. It is then compiled again each time you switch.

## Editor

- In one editor window, the support for Go works for one app.
- If the editor was open before the first `next-go-bridge init` or `next dev`, restart the Go language server.
- The editor support does not work on Windows.
