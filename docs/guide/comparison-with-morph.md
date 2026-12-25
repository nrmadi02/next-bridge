# Comparison with Morph

[Morph](https://github.com/morphtools/morph) also gives Next.js routes in Go a typed TypeScript client. This page compares next-bridge 1.1.0-beta.6 with Morph 0.2.0, which was released on 2026-12-22. It was checked on 2026-12-23, and the parts about OpenAPI on 2026-12-25, in the documentation and the source of that version. Morph changes quickly, so check its [current documentation](https://morphtools.dev/docs) too.

Both projects are MIT licensed, and both use the Go routes of Next.js, which are experimental.

## Where Morph is ahead

- **An OpenAPI document that stays up to date.** Both can write one. Morph can also [update it](https://morphtools.dev/docs/openapi) during development, and its `check` command reports an old one. With next-bridge, you run [a command](openapi.md#keep-it-up-to-date).
- **Middleware.** A Morph route folder can have a [`Middleware`](https://morphtools.dev/docs/middleware) function that runs before its routes. In next-bridge, each route names its [guard](authentication.md#write-a-guard), which can only check the caller.
- **Checks of the response.** The client of Morph compares each response with the Go type, and reports a difference. next-bridge checks that the response is JSON, and trusts its content.
- **More types.** Morph can turn integers into `bigint`, times into `Date`, and `[]byte` into `Uint8Array`. next-bridge offers `number` or `string`.
- **Schemas for other libraries.** Each Morph route has a [Standard Schema](https://morphtools.dev/docs/standard-schema) of its input and result. next-bridge has [one for the input](forms.md), which works only in the browser.
- **Tools.** Morph has commands that create, list, and check routes, with JSON output for scripts, and it writes rules for coding agents.
- **Benchmarks.** Morph publishes [load tests](https://morphtools.dev/docs/benchmarks). next-bridge only measures [what it adds](performance.md) to a small request.

## Where next-bridge is ahead

- **Routes in TypeScript.** `route.ts` and `route.go` have the same calls, errors, and types, so a route can [move between the languages](go-and-typescript.md). Morph only covers Go.
- **Streaming.** Morph routes receive and return [JSON only](https://morphtools.dev/docs/limits#routes).
- **Files.** For the same reason, Morph has no forms with uploads, and no downloads.
- **Errors with typed data.** Each error code can have its own data.
- **Rules in tags.** Rules such as `min`, `max`, and `email` are in the struct. All broken rules are reported together, and many also run in the browser.
- **More in the OpenAPI document.** The [document](openapi.md) of next-bridge has the errors of each route with their data, rules from Go such as `min` and `max`, forms, files, and streams. That of Morph has one general error, no rules, and no routes in catch-all folders.
- **Cookies on the server.** Calls in Server Components forward the cookies of the visitor.
- **Calls without HTTP.** The server can call a `route.ts` [directly](direct-calls.md).

## Details

| | Morph 0.2.0 | next-bridge 1.1.0-beta.6 |
|---|---|---|
| Routes in `route.go` | Yes | Yes |
| Routes in `route.ts` | No | Yes |
| Streaming | No | Yes |
| Uploads and downloads | No | Yes |
| React Query and SWR | Yes, with a package for each | Yes |
| OpenAPI 3.1 | Yes, and can be updated during development | Yes, [with a command](openapi.md) |
| Middleware | Yes, for each folder | Only [guards](authentication.md#write-a-guard), for each route |
| The `route.go` file | Generated from functions with a `// morph:GET` comment | Written by you, and never changed |
| Generated client | In `morph/`, which you commit | In `.next-bridge/`, which Git ignores |
| Data in an error | `code`, `message`, and sometimes `field` | `code`, `message`, and typed `data` |
| Required fields and types | Checked in the client and on the server | Checked in the browser and on the server |
| Rules for values | Code in `Validate()`. Enums are checked from the type | `validate` tags, and `Validate()` for the rest |
| Broken rules in a response | One | All |
| Fields that the struct does not have | Rejected | Ignored |
| Largest body | 1 MB | 1 MB for JSON and 10 MB for forms. Can be changed for each route |
| Cookies in Server Components | You pass them on | Forwarded, and can be turned off |
| Oldest Go version | 1.27 | 1.26 |
| API | Can change before 1.0 | Can change before 1.1 |
| Windows | Not supported | Not tested |
| Vercel and similar platforms | Not tested | Not tested |

## Which one

Choose Morph if all your typed routes are in Go and return JSON, and you want middleware or its tools. Choose next-bridge if you want routes in TypeScript and Go behind one client, streams, or files.

The support for the Go language server in next-bridge contains code from Morph, see [THIRD_PARTY_NOTICES](../../packages/next-bridge/go-scanner/THIRD_PARTY_NOTICES).
