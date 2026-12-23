# Go and TypeScript

A route can move from `route.ts` to `route.go`, or back, and its callers do not change. This page says what you can rely on.

## What is the same

- The name of the call, its input, and its result
- The status codes, the error codes, and the `path` of each validation issue
- The order of the checks: origin, size, body, required fields, rules, your handler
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
| Request | `bridge.Request(ctx)` | `request` |
| Status, headers, cookies | `bridge.Response(ctx)` | `res` |
| The caller left | `ctx.Done()` | `signal`, in streams. In files, `body` is cancelled |
| No content | Return `bridge.Empty` | Return nothing |

## Move a route

1. Write the new file with the same handler name and the same field names.
2. Delete the old file. A folder cannot have both.
3. Run `npx tsc --noEmit`. TypeScript reports every caller that the change breaks.

## Differences

These are known, and stay as they are:

| | Go | TypeScript |
|---|---|---|
| Text of validation messages | From next-bridge | From your schema library |
| A rule across fields | `path` is `""` | `path` is `body`, if the rule is on the body schema |
| A time with whole seconds | `2026-01-02T03:04:05Z` | `2026-01-02T03:04:05.000Z`. Both are valid RFC 3339 |
| `min` and `max` of a string | Count characters | Zod counts UTF-16 units, so many emoji count as two |
| Numbers in the query | `""` and `0x10` are errors | `z.coerce.number()` accepts both, `""` as 0 |
| Booleans in the query | `false` is false | `z.coerce.boolean()` reads the text `"false"` as true |
| Invalid Unicode (a lone surrogate) | Becomes `U+FFFD` | Is kept |
| An uploaded file without a content type | `ContentType` is `""` | `type` is `text/plain` |
| Files of a form | 1 MB in memory, the rest in a temporary file | In memory |
| Variables in `next dev` | Each `route.go` is a process of its own, so routes do not share variables | |
| [Direct calls](direct-calls.md) | Not available. The server client always uses HTTP | Can be turned on |
| `GET` during `next build` | Never runs | With Cache Components, Next.js can run a handler that reads nothing from the request, and store its result. Call `await connection()` from `next/server` first to prevent it |
