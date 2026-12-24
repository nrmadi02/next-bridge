# Errors

Every error has the same form, in both languages:

```json
{ "code": "POST_LOCKED", "message": "The post is locked", "data": { "lockedBy": "Ann" } }
```

## Define an error

Each error has a code, a status, and optionally data. List it in the route, so that callers know its type.

In Go, below the code of the [quick start](quick-start.md#2-write-a-route):

<!-- source: go/app/api/posts/[id]/route.go#errors -->
```go
type LockedData struct {
	LockedBy string `json:"lockedBy"`
}

var ErrLocked = bridge.DefineError[LockedData]("POST_LOCKED", http.StatusLocked)

type UpdateReq struct {
	ID   string `path:"id"`
	Body struct {
		Title string `json:"title" validate:"min=3,max=100"`
	}
}

func update(ctx context.Context, req UpdateReq) (Post, error) {
	if req.ID == "1" {
		return Post{}, ErrLocked.New(LockedData{LockedBy: "Ann"}, "The post is locked")
	}
	return Post{ID: req.ID, Title: req.Body.Title}, nil
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(update, bridge.WithErrors(ErrLocked))(w, r)
}
```

In TypeScript:

<!-- source: ts/app/api/posts/[id]/route.ts#errors -->
```ts
import { defineError } from "next-go-bridge/server";

const ErrLocked = defineError<{ lockedBy: string }>()("POST_LOCKED", 423);

export const PATCH = defineHandler({
  params: z.object({ id: z.string() }),
  body: z.object({ title: z.string().min(3).max(100) }),
  errors: [ErrLocked],
  handler: async function update({ params, body }) {
    if (params.id === "1") throw ErrLocked.new({ lockedBy: "Ann" }, "The post is locked");
    return { id: params.id, title: body.title };
  },
});
```

The extra `()` after the type is needed, because TypeScript cannot take one type from you and find the other by itself.

An error without data, in Go:

<!-- source: go/app/api/reports/route.go#error -->
```go
var ErrBusy = bridge.DefineError[bridge.Empty]("REPORTS_BUSY", http.StatusServiceUnavailable)

func create(ctx context.Context, req CreateReq) (Report, error) {
	if req.Body.Name == "busy" {
		return Report{}, ErrBusy.New(bridge.Empty{}, "Try again later")
	}
	return Report{Name: req.Body.Name}, nil
}
```

In TypeScript, use `defineError("REPORTS_BUSY", 503)` and `ErrBusy.new("Try again later")`, as in [Options](writing-routes.md#options).

## Handle errors

With `safe`, the code tells TypeScript which data there is:

<!-- source: shared/examples/errors.ts#safe -->
```ts
const result = await api.posts.update.safe({ id, body: { title } });

if (result.ok) {
  return `Saved: ${result.data.title}`;
}
switch (result.error.code) {
  case "POST_LOCKED":
    return `Locked by ${result.error.data.lockedBy}`;
  case "VALIDATION_ERROR":
    return result.error.data.issues.map((issue) => issue.path).join(", "); // "body.title"
  default:
    return result.error.message;
}
```

With `try` and `catch`, use `isError`. It gives the error the same types:

<!-- source: shared/examples/errors.ts#any-code -->
```ts
try {
  const post = await api.posts.update({ id, body: { title } });
  return `Saved: ${post.title}`;
} catch (error) {
  if (!api.posts.update.isError(error)) throw error; // not from this call
  switch (error.code) {
    case "POST_LOCKED":
      return `Locked by ${error.data.lockedBy}`;
    case "UNAUTHORIZED":
      return "Log in first";
    default:
      return "The post was not saved";
  }
}
```

- Without a code, `isError` accepts only errors of this call. The same code can have other data in another route.
- Always write a `default`. After a deployment, the server can send a code that an open page does not know yet.
- `isError` is false for everything else, such as a cancelled request. Throw it again.

If you need only one code, pass it as the second argument:

<!-- source: shared/examples/errors.ts#caught -->
```ts
try {
  await api.posts.update({ id, body: { title: "New title" } });
} catch (error) {
  if (!api.posts.update.isError(error, "POST_LOCKED")) throw error;
  return error.data.lockedBy;
}
```

With a code, `isError` does not check which call failed. The error can then come from another route that has the same code.

A `BridgeError` has `code`, `message`, `status`, `data`, and `operation`. `status` is `undefined` if there was no response. `operation` is the name of the call that failed, such as `"posts.update"`.

`isTemporaryError(error)` from `next-go-bridge/client` tells you if the same request can succeed later. It is true for `NETWORK_ERROR` and for a status of 500 or more. It is false for `TOO_MANY_REQUESTS`, because repeating the request at once makes it worse. [React Query and SWR](react-query-and-swr.md#retries) can use it.

If you cancel a request, the call throws the reason of the signal, and not a `BridgeError`. This is also true for `safe`.

## Built-in errors

These codes are always part of the type. You do not need to list them.

| Code | Status | When |
|---|---|---|
| `VALIDATION_ERROR` | 400 | The input is wrong. `data.issues` says where |
| `BAD_REQUEST` | 400 | The body is not JSON, or the form is not valid or was [cut off](files.md#size-limits) |
| `CROSS_ORIGIN_REQUEST` | 403 | Another site sent the request |
| `PAYLOAD_TOO_LARGE` | 413 | The body is larger than the limit |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | The body does not have the type `application/json`, or `multipart/form-data` for a form |
| `INTERNAL_SERVER_ERROR` | 500 | Any other error in the handler |
| `NETWORK_ERROR` | | There was no complete response, for example because a [download](files.md#when-a-download-fails) broke off |
| `INVALID_RESPONSE` | | The response is not from next-bridge, for example the page of a proxy, or a redirect |
| `STREAM_TRUNCATED` | | A [stream](streaming.md#errors) ended too early |

If a body is much too large, the server can close the connection while the caller is still sending. The caller then gets a `NETWORK_ERROR` instead of `PAYLOAD_TOO_LARGE`.

You can send these from a handler:

| Code | Status | Go | TypeScript |
|---|---|---|---|
| `BAD_REQUEST` | 400 | `bridge.BadRequest(message)` | `ErrBadRequest.new(message)` |
| `UNAUTHORIZED` | 401 | `bridge.Unauthorized(message)` | `ErrUnauthorized.new(message)` |
| `FORBIDDEN` | 403 | `bridge.Forbidden(message)` | `ErrForbidden.new(message)` |
| `NOT_FOUND` | 404 | `bridge.NotFound(message)` | `ErrNotFound.new(message)` |
| `CONFLICT` | 409 | `bridge.Conflict(message)` | `ErrConflict.new(message)` |
| `TOO_MANY_REQUESTS` | 429 | `bridge.TooManyRequests(message)` | `ErrTooManyRequests.new(message)` |

In TypeScript, `notFound()`, `forbidden()`, and `unauthorized()` from `next/navigation` work too.

## Redirects

`redirect()` in a `route.ts` answers the request with a redirect, as in every Next.js route. A visitor who opens the URL of the route moves to the other page. A visitor whose page calls the route with `api` does not:

- The server client does not follow the redirect. The call fails with `INVALID_RESPONSE`, also with [direct calls](direct-calls.md).
- In the browser, `fetch` follows the redirect, but the page stays the same. If the target is a page, such as `/login`, the call fails with `INVALID_RESPONSE`.

So send an error from the handler, such as `UNAUTHORIZED`, and let the caller redirect: with `redirect()` in a Server Component or Server Action, or with `router.push()` in a Client Component.

## Other errors

Any other error, a panic in Go, and an error that the route does not list become `INTERNAL_SERVER_ERROR`. The server writes the details to its log. The caller only gets them if `NODE_ENV` is `development`.

In Go, this includes a panic in the handler, but not in a goroutine that you start yourself. Such a panic ends the Go server with all its requests, as in every Go program. Call `recover` in the goroutine.

### Send them to another service

In Go, next-bridge writes these errors with the default logger of [`log/slog`](https://pkg.go.dev/log/slog), and with the context of the request. So a service such as Sentry or Datadog can get them from a `slog` handler. Some of these services have a handler of their own. This package has one that you can fill in:

<!-- source: go/internal/errorlog/errorlog.go -->
```go
// Package errorlog sends the internal errors of the routes that import it to another service.
package errorlog

import (
	"context"
	"log/slog"
	"os"
)

func init() {
	slog.SetDefault(slog.New(handler{slog.NewTextHandler(os.Stderr, nil), send}))
}

// send gets the original error. For a panic, stack says where it happened.
func send(ctx context.Context, err error, stack string) {
	// Call the SDK of your service here.
}

// handler writes the log, and also passes the errors to send.
type handler struct {
	slog.Handler
	send func(ctx context.Context, err error, stack string)
}

func (h handler) Handle(ctx context.Context, record slog.Record) error {
	var err error
	var stack string
	record.Attrs(func(attr slog.Attr) bool {
		switch attr.Key {
		case "error":
			err, _ = attr.Value.Any().(error)
		case "stack":
			stack = attr.Value.String()
		}
		return true
	})
	if err != nil && record.Level >= slog.LevelError {
		h.send(ctx, err, stack)
	}
	return h.Handler.Handle(ctx, record)
}

// Without these two, the loggers from slog.With and slog.WithGroup would not call send.

func (h handler) WithAttrs(attrs []slog.Attr) slog.Handler {
	return handler{h.Handler.WithAttrs(attrs), h.send}
}

func (h handler) WithGroup(name string) slog.Handler {
	return handler{h.Handler.WithGroup(name), h.send}
}
```

Import it in **every** `route.go`:

<!-- source: go/app/api/health/route.go#import -->
```go
import (
	"context"
	"net/http"
	"time"

	_ "example.com/docs/internal/errorlog" // sends the internal errors of this route to another service
	bridge "github.com/nrmadi02/next-bridge/go"
)
```

In `next dev`, each `route.go` is a process of its own, so a route without the import does not send its errors. In production, one import is enough for all routes.

- The attribute `error` is the error that your handler returned, so `errors.Is` and `errors.As` work. The other attributes are `method` and `path`.
- The handler decides how to write the error. `slog.NewJSONHandler` uses `MarshalJSON` if the error has it, and otherwise the text.
- For a panic, `error` has only its text, and `stack` says where it happened.
- If the caller has left, and the error is `context.Canceled`, the level is `DEBUG`, and this package does not send it.
- `send` runs before the caller gets the answer, so it should not wait for the network.

In TypeScript, next-bridge writes these errors with `console.error`, and also passes them to one function of yours. Set it in [`instrumentation.ts`](https://nextjs.org/docs/app/api-reference/file-conventions/instrumentation), next to the `app` folder. Next.js runs this file when the server starts, so one is enough for all routes, except those with `runtime = "edge"`: the example skips that runtime, because most code for such services needs Node.js. Here, `report` is your own code:

<!-- source: ts/instrumentation.ts -->
```ts
export async function register() {
  if (process.env.NEXT_RUNTIME === "edge") return;
  const { onInternalError } = await import("next-go-bridge/server");
  const { report } = await import("./lib/error-service");
  onInternalError((error, request) => report(error, { method: request.method, path: request.nextUrl.pathname }));
}
```

- `error` is the value that your handler threw. `request` is the request that the handler got. Its body may have been read.
- Do not send all headers of the request, because the cookies are in them.
- The function also gets errors of [direct calls](direct-calls.md), and errors after a stream or a file has started. It does not get errors that the route lists, the built-in ones, or a caller that left.
- The caller does not wait for the function. If the function fails, that error goes to `console.error`.
- There is only one function. If you call `onInternalError` again, it replaces the first.
- The `onRequestError` of Next.js does not get these errors, because next-bridge has already turned them into responses. Keep it for your pages.
