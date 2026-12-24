# Authentication

next-bridge has no login of its own. You write the check, next-bridge runs it before it reads the input, and the caller gets a typed error. This page uses a session cookie: a random ID in the browser, and the session itself on the server.

> [!IMPORTANT]
> A route is a public URL. Anyone can call it, also without your pages. **Check the caller in every route that is not for everyone.** A check in `proxy.ts` or in a page [is not enough](#proxyts-is-not-enough).

## Write a guard

A guard is a function that finds out who is calling. Write one, and use it in every route that is not for everyone. It must fail closed: without a valid session, it returns an error, and never an empty user. Do not use a function of a login library directly if its result is an object that can say "no user", such as `{ user: null }`. next-bridge cannot see that.

In Go, for example in `internal/auth/auth.go`:

<!-- source: go/internal/auth/auth.go#user -->
```go
// Package auth finds out who sent a request.
package auth

import (
	"context"

	bridge "github.com/nrmadi02/next-bridge/go"
)

// RequireUser returns the user who sent the request, or an UNAUTHORIZED error.
var RequireUser = bridge.DefineGuard(requireUser)

func requireUser(ctx context.Context) (User, error) {
	cookie, err := bridge.Request(ctx).Cookie("session")
	if err != nil {
		return User{}, bridge.Unauthorized("You are not logged in")
	}
	user, found, err := FindSession(ctx, cookie.Value)
	if err != nil {
		return User{}, err // the caller gets INTERNAL_SERVER_ERROR
	}
	if !found {
		return User{}, bridge.Unauthorized("You are not logged in")
	}
	return user, nil
}
```

In TypeScript, for example in `lib/auth.ts`:

<!-- source: ts/lib/auth.ts#user -->
```ts
import { defineGuard, ErrForbidden, ErrUnauthorized } from "next-go-bridge/server";
import { findSession } from "./sessions";

/** Returns the user who sent the request, or throws an UNAUTHORIZED error. */
export const requireUser = defineGuard(async (request) => {
  const id = request.cookies.get("session")?.value;
  const session = id && (await findSession(id)); // if it throws, the caller gets INTERNAL_SERVER_ERROR
  if (!session) throw ErrUnauthorized.new("You are not logged in");
  return session.user;
});
```

`FindSession` and `findSession` are your own code. They look for the ID in your database, and also check if the session has expired. If the database does not answer, the caller gets an `INTERNAL_SERVER_ERROR`, and the handler does not go on.

Do not keep sessions in a variable. In `next dev`, each `route.go` is a process of its own, and does not see the variables of the others.

A token in the `Authorization` header works in the same way. Read it from `bridge.Request(ctx)` or `request`.

## Use the guard in a route

Name the guard in the route, and call it in the handler to get the user. In Go:

<!-- source: go/app/api/notes/route.go#list -->
```go
type ListReq struct {
	Search string `query:"search,omitempty" validate:"max=100"`
}

type ListRes struct {
	Items []notes.Note `json:"items"`
}

func list(ctx context.Context, req ListReq) (ListRes, error) {
	user, err := auth.RequireUser(ctx)
	if err != nil {
		return ListRes{}, err
	}
	return ListRes{Items: notes.List(user.Name, req.Search)}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(list, bridge.Before(auth.RequireUser))(w, r)
}
```

In TypeScript:

<!-- source: ts/app/api/notes/route.ts#list -->
```ts
import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { addNote, notes } from "@/lib/notes";

export const GET = defineHandler({
  before: requireUser,
  query: z.object({ search: z.string().max(100).optional() }),
  handler: async function list({ request, query: { search = "" } }) {
    const user = await requireUser(request);
    const items = [...notes.values()].filter((note) => note.owner === user.name && note.text.includes(search));
    return { items };
  },
});
```

- **With `Before` or `before`, the guard runs before the input is read.** A caller without a session gets `UNAUTHORIZED`, also if the input is wrong. An upload from such a caller is not parsed or stored.
- **The call in the handler returns the same result.** The session is looked up once per request, no matter how often you call the guard. If you forget the option, the call still rejects the request, only later.
- In TypeScript, do not forget the `await`. Without it, the call in the handler rejects nobody, and Next.js only logs an `unhandledRejection`. With `before`, the request is still rejected.
- The guard works in the same way for a [stream](streaming.md) and a [file](files.md).

A guard that returns the wrong thing rejects everyone:

- An empty result without an error, such as `nil`, `false`, or a struct with only zero values, becomes an `INTERNAL_SERVER_ERROR`. In TypeScript, a guard that can return `null`, `undefined`, or `false` does not compile.
- The same happens if the guard returns its rejection as the result. In TypeScript, throw `ErrUnauthorized.new(...)`, and do not return it or a `Response`. In Go, return it as the error.
- If there is no user, for example because you check an API key, return `true`. In Go, `bridge.Empty` works too. In TypeScript, a function that you write outside of `defineGuard` needs the return type `Promise<true>` for that.

A guard gets no input, and it must not read the body, because the handler would then find it empty. In Go, all callers in a request get the same value, so do not change what a pointer in it points to.

next-bridge has no guard for all routes at once, so a route can miss one. The next section shows how to find it. Also write a [test](testing.md) that calls each private route without a cookie and expects status 401.

### Find routes without a guard

This command lists all operations with their guards:

```bash
npx next-go-bridge routes
```

```text
METHOD  PATH          OPERATION       RUNTIME  KIND  GUARD             SOURCE
GET     /api/notes    notes.list      go       json  auth.RequireUser  app/api/notes/route.go:29
POST    /api/notes    notes.create    go       json  auth.KeepSession  app/api/notes/route.go:49
POST    /api/session  session.login   go       json  -                 app/api/session/route.go:64
```

- `-` means that the route has no `Before` or `before`. The handler can still check the caller itself.
- `(inline)` means that the guard has no name, for example because it is written directly in the options. Several guards of a route in Go are separated by commas.
- **Handlers without next-bridge are not in the list**, for example a plain `export async function GET()`. Check those yourself.
- The list shows the name of the guard, not what it does.

With `--json`, the output is an array for other programs. `guard` is `null` if there is none:

```json
[
  {
    "operation": "notes.list",
    "method": "GET",
    "path": "/api/notes",
    "runtime": "go",
    "kind": "json",
    "guard": "auth.RequireUser",
    "file": "app/api/notes/route.go",
    "line": 29
  }
]
```

Use it in CI to stop a new route that has no guard. Everything that may go without one is in a list, so adding to it is a decision that a reviewer sees. This is `scripts/check-guards.mjs`:

<!-- source: shared/scripts/check-guards.mjs -->
```mjs
// Reads the output of "next-go-bridge routes --json", and fails if an operation has no guard.
import { json } from "node:stream/consumers";

/** Everyone can call these, or their handler checks the caller in another way. */
const withoutGuard = ["session.login", "session.logout"];

const operations = await json(process.stdin);
for (const { operation, guard, file, line } of operations) {
  if (guard === null && !withoutGuard.includes(operation)) {
    console.error(`${file}:${line}: ${operation} has no guard`);
    process.exitCode = 1;
  }
}
```

Run both commands in CI, after the dependencies are installed:

```bash
npx next-go-bridge gen
npx next-go-bridge routes --json | node scripts/check-guards.mjs
```

`gen` updates the path of next-bridge in `go.mod`, which `routes` does not do. If the code of a route has an error, `routes` prints it to stderr and nothing to stdout, so the script fails too. The path does not include the `basePath` of your Next.js config.

## Check what the user can do

A guard only says who is calling. If a permission depends on the data, check it in the handler. These handlers check if the note belongs to the user. In Go:

<!-- source: go/app/api/notes/[id]/route.go#remove -->
```go
type RemoveReq struct {
	ID string `path:"id" validate:"max=64"`
}

func remove(ctx context.Context, req RemoveReq) (bridge.Empty, error) {
	user, err := auth.RequireUser(ctx)
	if err != nil {
		return bridge.Empty{}, err
	}
	note, found := notes.Find(req.ID)
	if !found {
		return bridge.Empty{}, bridge.NotFound("There is no such note")
	}
	if note.Owner != user.Name && user.Role != "admin" {
		return bridge.Empty{}, bridge.Forbidden("This is not your note")
	}
	notes.Delete(note.ID)
	return bridge.Empty{}, nil
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(remove, bridge.Before(auth.RequireUser))(w, r)
}
```

In TypeScript:

<!-- source: ts/app/api/notes/[id]/route.ts#remove -->
```ts
import { defineHandler, ErrForbidden, ErrNotFound } from "next-go-bridge/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { notes } from "@/lib/notes";

export const DELETE = defineHandler({
  before: requireUser,
  params: z.object({ id: z.string().max(64) }),
  handler: async function remove({ request, params }) {
    const user = await requireUser(request);
    const note = notes.get(params.id);
    if (!note) throw ErrNotFound.new("There is no such note");
    if (note.owner !== user.name && user.role !== "admin") {
      throw ErrForbidden.new("This is not your note");
    }
    notes.delete(note.id);
  },
});
```

| Error | Status | Meaning |
|---|---|---|
| `UNAUTHORIZED` | 401 | We do not know who you are. Log in |
| `FORBIDDEN` | 403 | We know who you are, and you cannot do this |
| `NOT_FOUND` | 404 | Also a good answer if the user should not learn that the note exists |

These [errors are built in](errors.md#built-in-errors), so you do not list them in the route.

### A guard for a role

If a permission depends only on the user, it can be a guard too. It can call the first guard, and the session is still looked up once. In Go:

<!-- source: go/internal/auth/auth.go#admin -->
```go
// RequireAdmin returns the user, and rejects everyone who is not an admin.
var RequireAdmin = bridge.DefineGuard(requireAdmin)

func requireAdmin(ctx context.Context) (User, error) {
	user, err := RequireUser(ctx)
	if err != nil {
		return User{}, err
	}
	if user.Role != "admin" {
		return User{}, bridge.Forbidden("Only an admin can do this")
	}
	return user, nil
}
```

In TypeScript:

<!-- source: ts/lib/auth.ts#admin -->
```ts
/** Returns the user, and rejects everyone who is not an admin. */
export const requireAdmin = defineGuard(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") throw ErrForbidden.new("Only an admin can do this");
  return user;
});
```

In TypeScript, the `await` is needed here too. Without it, the second guard does not wait for the first one, and lets everyone pass, also with `before`.

Use it like the first one, with `bridge.Before(auth.RequireAdmin)` or `before: requireAdmin`. If the user is not an admin, the caller gets `FORBIDDEN`. An error of your own must be [listed in the route](errors.md#define-an-error), as for a handler.

## Log in and out

The login checks the password, creates a session, and [sets a cookie](writing-routes.md#the-request-and-the-response). In Go:

<!-- source: go/app/api/session/route.go#session -->
```go
type LoginReq struct {
	Body struct {
		User     string `json:"user" validate:"max=100"`
		Password string `json:"password" validate:"max=100"`
	}
}

func login(ctx context.Context, req LoginReq) (bridge.Empty, error) {
	user, ok, err := auth.CheckPassword(ctx, req.Body.User, req.Body.Password)
	if err != nil {
		return bridge.Empty{}, err
	}
	if !ok {
		return bridge.Empty{}, bridge.Unauthorized("The name or the password is wrong")
	}
	id, err := auth.NewSession(ctx, user)
	if err != nil {
		return bridge.Empty{}, err
	}
	auth.SetSessionCookie(ctx, id, auth.SessionLifetime)
	return bridge.Empty{}, nil
}

func logout(ctx context.Context, _ bridge.Empty) (bridge.Empty, error) {
	if cookie, err := bridge.Request(ctx).Cookie("session"); err == nil {
		if err := auth.EndSession(ctx, cookie.Value); err != nil {
			return bridge.Empty{}, err
		}
	}
	auth.SetSessionCookie(ctx, "", -time.Second) // the browser deletes the cookie
	return bridge.Empty{}, nil
}
```

`SetSessionCookie` is in the package `auth`, because [another function](#keep-active-users-logged-in) needs it too:

<!-- source: go/internal/auth/cookie.go#set -->
```go
// SetSessionCookie sends the ID to the browser. With a negative lifetime, the browser deletes the cookie.
func SetSessionCookie(ctx context.Context, id string, lifetime time.Duration) {
	bridge.Response(ctx).SetCookie(&http.Cookie{
		Name:     "session",
		Value:    id,
		MaxAge:   int(lifetime.Seconds()),
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   os.Getenv("NODE_ENV") != "development",
	})
}
```

In TypeScript, with the options of the cookie in `lib/session-cookie.ts`:

<!-- source: ts/lib/session-cookie.ts#cookie -->
```ts
/** The options of the session cookie. */
export const cookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV !== "development",
  maxAge: sessionLifetime,
} as const;
```

<!-- source: ts/app/api/session/route.ts#session -->
```ts
import { defineHandler, ErrUnauthorized } from "next-go-bridge/server";
import { z } from "zod";
import { cookieOptions } from "@/lib/session-cookie";
import { endSession, newSession } from "@/lib/sessions";
import { checkPassword } from "@/lib/users";

export const POST = defineHandler({
  body: z.object({ user: z.string().max(100), password: z.string().max(100) }),
  handler: async function login({ body, res }) {
    const user = await checkPassword(body.user, body.password);
    if (!user) throw ErrUnauthorized.new("The name or the password is wrong");
    res.setCookie("session", await newSession(user), cookieOptions);
  },
});

export const DELETE = defineHandler({
  handler: async function logout({ request, res }) {
    const id = request.cookies.get("session")?.value;
    if (id) await endSession(id);
    res.setCookie("session", "", { ...cookieOptions, maxAge: 0 }); // the browser deletes the cookie
  },
});
```

- The ID must be long and random, such as `rand.Text()` in Go, or `randomBytes(32).toString("hex")` in Node.js. Both are also [safe in a URL](calling-routes.md#cookies-and-headers), which cookie values must be.
- `HttpOnly` hides the cookie from JavaScript in the browser. `Secure` sends it only over HTTPS. `SameSite=Lax` keeps it out of most requests from other sites.
- Delete the session on the server when the user logs out. A copy of the cookie is then worthless.
- next-bridge already rejects `POST`, `PUT`, `PATCH`, and `DELETE` [from other sites](writing-routes.md#requests-from-other-sites). It does not reject `GET`, so a `GET` handler must not change data.

If you call the login from a Client Component, the browser stores the cookie. If you call it from a Server Action, next-bridge [passes the cookie on](calling-routes.md#cookies-and-headers) to the browser.

This is enough for most apps. If your login gives you a token that is valid only for some minutes, see [Refresh tokens](refresh-tokens.md).

### Keep active users logged in

The session above ends after a fixed time, also for a user who is active. This guard starts the time again. In Go:

<!-- source: go/internal/auth/cookie.go#keep -->
```go
// KeepSession does the same as RequireUser, and the session starts its lifetime again.
var KeepSession = bridge.DefineGuard(keepSession)

func keepSession(ctx context.Context) (User, error) {
	user, err := RequireUser(ctx)
	if err != nil {
		return User{}, err
	}
	cookie, err := bridge.Request(ctx).Cookie("session")
	if err != nil {
		return User{}, err
	}
	if err := ExtendSession(ctx, cookie.Value); err != nil {
		return User{}, err
	}
	SetSessionCookie(ctx, cookie.Value, SessionLifetime)
	return user, nil
}
```

In TypeScript:

<!-- source: ts/lib/session-cookie.ts#keep -->
```ts
/** Does the same as requireUser, and the session starts its lifetime again. */
export const keepSession = defineGuard(async (request, res) => {
  const user = await requireUser(request);
  const id = request.cookies.get("session")!.value; // requireUser has read it
  await extendSession(id);
  res.setCookie("session", id, cookieOptions);
  return user;
});
```

In these examples, the route that creates a note uses it instead of the first guard. Each new note then keeps its user logged in.

- `ExtendSession` and `extendSession` are your own code. They must not bring back a session that has ended.
- The cookie is only sent if the handler succeeds.
- Use this guard in routes that the browser calls. A Server Component [cannot change cookies](calling-routes.md#cookies-and-headers), so the session would live longer, but not the cookie.

## Use it in a Server Component

The server client sends the cookies of the visitor to your route, so the handler sees the same session. The page only decides what to show:

<!-- source: shared/app/notes/page.tsx -->
```tsx
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { api } from "@/lib/api.server";

async function Notes() {
  const result = await api.notes.list.safe();
  if (!result.ok) {
    if (result.error.code === "UNAUTHORIZED") redirect("/login");
    throw result.error;
  }
  return <ul>{result.data.items.map((note) => <li key={note.id}>{note.text}</li>)}</ul>;
}

export default function Page() {
  return (
    <Suspense>
      <Notes />
    </Suspense>
  );
}
```

- Throw all other errors, as above. Do not show the page as if the list were empty.
- With `forward: false`, no cookies are sent. The handler then answers `UNAUTHORIZED`.
- A `redirect()` inside the handler [does not move the visitor](errors.md#redirects). Do it in the page.
- A Server Action is a public URL too. If it does more than call a route, it needs a check of its own.

## Use it in a Client Component

Any call can fail with `UNAUTHORIZED`, for example because the session has expired. To open the login page in one place, use the [`fetch` option](calling-routes.md#one-function-for-all-requests) of the client.

## proxy.ts is not enough

A `proxy.ts` can send visitors without a cookie to the login page, before your app renders anything:

<!-- source: shared/proxy.ts#session -->
```ts
import { type NextRequest, NextResponse } from "next/server";

/** Only a shortcut to the login page. Every value of the cookie passes, also a wrong one. */
export function proxy(request: NextRequest) {
  if (request.cookies.has("session")) return NextResponse.next();
  return NextResponse.redirect(new URL("/login", request.url));
}

export const config = {
  matcher: [
    "/notes",
  ],
};
```

This is good for the visitor, but it protects nothing:

- It only sees that there is a cookie. `session=wrong` passes.
- [Direct calls](direct-calls.md) do not go through `proxy.ts`. If the check is only there, they run without any check.
- It is easy to forget a route in the `matcher`.

Keep the routes in `app/api` out of the `matcher` if you can. Next.js [cuts off their bodies after 10 MB](files.md#size-limits) if it matches them.
