# Go and TypeScript

A route can move from `route.ts` to `route.go`, or back, and its callers do not change. This page says what you can rely on, how to move a route, and what to check.

## What is the same

- The name of the call, its input, and its result
- The status codes, the error codes, and the `path` of each validation issue
- The order of the checks: origin, [guard](authentication.md#write-a-guard), size, body, required fields, rules, your handler
- The events of a stream, and what happens when the caller leaves
- The headers of a file, and that a failed download breaks the connection

The [demo app](../../examples/demo) has the same routes in both languages. CI sends the same requests to both, in development and in production, and compares the responses.

| | Go | TypeScript |
|---|---|---|
| Route | `bridge.Handle(fn)` | `defineHandler({ handler })` |
| Stream | `bridge.Stream(fn)` | `defineStream({ handler })` |
| File | `bridge.File(fn)` | `defineFile({ handler })` |
| Path, query, form, body | Tags in one struct | `params`, `query`, `form`, `body` |
| Uploaded file | `*bridge.Upload` | `File` |
| Rules | `validate` tags | The schema |
| Rules across fields | `Validate() error` | For example `refine` in Zod |
| Error | `bridge.DefineError[Data](code, status)` | `defineError<Data>()(code, status)` |
| Send an error | `return result, ErrX.New(data, message)` | `throw ErrX.new(data, message)` |
| Guard | `bridge.DefineGuard(check)`, `bridge.Before(guard)` | `defineGuard(check)`, `before: guard` |
| Request | `bridge.Request(ctx)` | `request` |
| Status, headers, cookies | `bridge.Response(ctx)` | `res` |
| The caller left | `ctx.Done()` | `signal`, in streams. In files, `body` is cancelled |
| No content | Return `bridge.Empty` | Return nothing |

## Move a route from TypeScript to Go

Your app needs Go and a `go.mod`. If it has none yet, install Go and run `npx next-go-bridge init` again.

1. **Write the `route.go`** in the same folder. Use the same name for the handler function, and the same names for all fields.
2. **Delete the `route.ts`.** A folder cannot have both. Until you delete it, next-bridge reports an error, and in `next dev` other routes can fail too. You do not need to restart `next dev` afterwards.
3. **Check the types.** Run `npx next typegen` and `npx tsc --noEmit`. TypeScript reports every caller that the change breaks.
4. **Go through the list below.** TypeScript cannot see these points.
5. **Call the route** with a good input, a wrong input, and without a login. If the `route.ts` had [tests](testing.md), write them again in Go.

The callers do not change. That includes React Query and SWR, because the keys stay the same.

### What to check

**Who can call it**

- The Go route has a [guard](authentication.md) too. The guard in TypeScript does not move by itself.
- Both languages must find the same sessions, so keep them in a database and not in a variable.
- Options such as `trustedOrigins` and `maxBodySize` are repeated in Go: `bridge.TrustedOrigins(...)` and `bridge.MaxBodySize(...)`.

**Input**

- All rules of the schema are in `validate` tags or in [`Validate()`](validation.md#rules-across-fields). Changes that the schema made to a value, such as `trim()` or `default()`, are now code in the handler.
- Rules in `validate` tags see the value before such a change. For `trim().min(2)`, check the length after `strings.TrimSpace` in `Validate()`. The `path` of that issue is then `""`.
- `optional()` becomes `omitempty`, and `nullish()` becomes a pointer. With `omitempty`, the handler cannot tell a missing value from `""` or `0`, and rules such as `min=1` do not run for those. With a pointer, they do, but the caller can also send `null`. See [Required fields](validation.md#required-fields).
- Rules of an optional field start with `omitempty`.
- An enum has its values in `const`s and [in `oneof`](writing-routes.md#in-go).
- The browser knows [fewer rules from Go](validation.md#rules-from-go) than from an imported schema. The others now fail after a request. A form must handle that error too.
- If other files import the `schema.ts`, such as a form, they still use the old rules. Change or delete it.
- Your own messages from the schema are gone. Choose the text for your users by `path`.
- Strings, numbers, and booleans can be [read differently](#differences).

**Result**

- Fields have a `json` tag with the old name. Without one, the caller gets the Go name, such as `Title`.
- A field that was left out before needs `omitempty`. Structs and times need `omitzero`.
- Each error is defined in Go with the same code and status, and listed in `bridge.WithErrors`.
- Code that compares times as text accepts both `05Z` and `05.000Z`.

**On the server**

- [Direct calls](direct-calls.md) stop for this route. The server client now sends an HTTP request, so the [address of your app](deployment.md#the-address-of-the-app) must be right. The request goes through `proxy.ts`, if it matches.
- `React.cache`, `revalidatePath`, `cookies()`, and everything else from Next.js and npm does not exist in Go.
- Variables of a module, such as a cache or a pool of connections, are not shared between the two languages. In `next dev`, they are not shared between Go routes either. In production they are, if they are in a package that the routes import.
- Go runs requests at the same time, also in the middle of a handler. Protect a variable that handlers change, for example with a `sync.Mutex`.
- A panic in a goroutine that you start [ends the Go program](errors.md#other-errors) with all its requests.
- The build machine needs Go, and [the same system as the server](deployment.md#build).

## Move a route from Go to TypeScript

The steps are the same. Read the list from the other side, and also check:

- `arrays` names all fields of `query` and `form` that are lists.
- With Cache Components, a `GET` that reads nothing from the request is stored during the build. See the last row [below](#differences).
- If you use direct calls, the route is now called without HTTP, and skips `proxy.ts`.
- `form` is in memory as a whole.

## Differences

These are known, and stay as they are:

| | Go | TypeScript |
|---|---|---|
| Text of validation messages | From next-bridge | From your schema library |
| `message` of the built-in errors | Can differ, so use `code` | |
| A rule across fields | `path` is `""` | `path` is `body`, if the rule is on the body schema |
| A time with whole seconds | `2026-01-02T03:04:05Z` | `2026-01-02T03:04:05.000Z`. Both are valid RFC 3339 |
| Fractions of a second | Up to 9 digits | 3 digits |
| `min` and `max` of a string | Count characters | Zod counts UTF-16 units, so many emoji count as two |
| Numbers in the query | `""` and `0x10` are errors | `z.coerce.number()` accepts both, `""` as 0 |
| Booleans in the query | `false` is false | `z.coerce.boolean()` reads the text `"false"` as true. Use `z.union([z.boolean(), z.stringbool()])` |
| Invalid Unicode (a lone surrogate) | Becomes `U+FFFD` | Is kept |
| An uploaded file without a content type | `ContentType` is `""` | `type` is `text/plain` |
| Files of a form | 1 MB in memory, the rest in a temporary file | In memory |
| Details of internal errors | In the log of `slog`, which can [send them on](errors.md#send-them-to-another-service) | In `console.error`, and in [`onInternalError`](errors.md#send-them-to-another-service) |
| Variables in `next dev` | Each `route.go` is a process of its own, so routes do not share variables | |
| [Direct calls](direct-calls.md) | Not available. The server client always uses HTTP | Can be turned on |
| `GET` during `next build` | Never runs | With Cache Components, Next.js can run a handler that reads nothing from the request, and store its result. Call `await connection()` from `next/server` first to prevent it |
