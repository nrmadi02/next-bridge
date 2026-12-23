# Comparison with Morph

[Morph](https://github.com/morphtools/morph) also gives Next.js routes in Go a typed TypeScript client. This page compares next-bridge with Morph 0.1.16, checked on 2026-12-22 in its [documentation](https://morphtools.dev/docs) and source. Both projects change quickly, so check the current version of each. Both are MIT licensed, and both are early versions.

## Where Morph is ahead today

- **React Query and SWR.** Morph has [adapters](https://morphtools.dev/docs/tanstack-query) for both. next-bridge has none yet.
- **Checks before sending.** The client of Morph checks the fields and types of the input before it sends a request. next-bridge only checks on the server for now.
- **Middleware.** A Morph route folder can have a [`Middleware`](https://morphtools.dev/docs/middleware) function. next-bridge has no middleware.
- **Large integers.** Morph can map integers to `bigint`. next-bridge offers `number` or `string`.
- **Tools.** Morph has commands that create, list, and check routes, with JSON output for scripts and coding agents.
- **Benchmarks.** Morph publishes load tests. next-bridge has no performance measurements of requests.

## Where next-bridge is ahead today

- **Routes in TypeScript.** `route.ts` and `route.go` have the same calls, errors, and types. Morph only covers Go.
- **Streaming.** Morph routes receive and return [JSON only](https://morphtools.dev/docs/limits#routes).
- **Files.** For the same reason, Morph has no uploads and downloads.
- **Errors with typed data.** Each error code can have its own data.
- **Rules in tags.** Rules such as `min`, `max`, and `email` are in the struct, and all broken rules are reported together.

## Details

| | Morph 0.1.16 | next-bridge |
|---|---|---|
| Routes in `route.go` | Yes | Yes |
| Routes in `route.ts` | No | Yes |
| Streaming | No | Yes |
| Uploads and downloads | No | Yes |
| The `route.go` file | Generated from a function with a `// morph:GET` comment | Written by you, and never changed |
| Generated client | In `morph/`, which you commit | In `.next-bridge/`, which Git ignores |
| Data in an error | `code`, `message`, `field` | `code`, `message`, and typed `data` |
| Required fields and types | Checked in the client and on the server | Checked in the browser and on the server |
| Rules for values | Code in `Validate()`. Enums are checked from the type | `validate` tags, and `Validate()` for the rest |
| Report of broken rules | One field per response | All fields |
| Fields that the struct does not have | Rejected | Ignored |
| Cookies in Server Components | You pass them on | Forwarded, and can be turned off |
| React Query and SWR | Yes | Not yet |
| Oldest Go version | 1.27 | 1.26 |
| Windows | Not supported | Not tested |
| Vercel and similar platforms | Not tested | Not tested |

## Which one

Choose Morph if all your typed routes are in Go and return JSON, and you want React Query or SWR now. Choose next-bridge if you want TypeScript and Go routes behind one client, streams, or files.

The support for the Go language server in next-bridge contains code from Morph, see [THIRD_PARTY_NOTICES](../../packages/next-bridge/go-scanner/THIRD_PARTY_NOTICES).
