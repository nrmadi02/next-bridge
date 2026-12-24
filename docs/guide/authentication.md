# Authentication

next-bridge has no login of its own. You check the caller in your handlers, and next-bridge turns the answer into a typed error. This page uses a session cookie: a random ID in the browser, and the session itself on the server.

> [!IMPORTANT]
> A route is a public URL. Anyone can call it, also without your pages. **Check the caller in every handler that is not for everyone.** A check in `proxy.ts` or in a page [is not enough](#proxyts-is-not-enough).

## Write one helper

Put the check in one function, and call it first in each handler. It must fail closed: without a valid session, it returns an error, and never an empty user.

In Go, for example in `internal/auth/auth.go`:

<!-- source: go/internal/auth/auth.go -->
```go
// Package auth finds out who sent a request.
package auth

import (
	"context"

	bridge "github.com/nrmadi02/next-bridge/go"
)

// RequireUser returns the user who sent the request, or an UNAUTHORIZED error.
func RequireUser(ctx context.Context) (User, error) {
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

<!-- source: ts/lib/auth.ts -->
```ts
import type { NextRequest } from "next/server";
import { ErrUnauthorized } from "next-go-bridge/server";
import { findSession } from "./sessions";

/** Returns the user who sent the request, or throws an UNAUTHORIZED error. */
export async function requireUser(request: NextRequest) {
  const id = request.cookies.get("session")?.value;
  const session = id && (await findSession(id)); // if it throws, the caller gets INTERNAL_SERVER_ERROR
  if (!session) throw ErrUnauthorized.new("You are not logged in");
  return session.user;
}
```

`FindSession` and `findSession` are your own code. They look for the ID in your database, and also check if the session has expired. If the database does not answer, the caller gets an `INTERNAL_SERVER_ERROR`, and the handler does not go on.

Do not keep sessions in a variable. In `next dev`, each `route.go` is a process of its own, and does not see the variables of the others.

A token in the `Authorization` header works in the same way. Read it from `bridge.Request(ctx)` or `request`.

## Check what the user can do

A valid session only says who is calling. These handlers also check if the note belongs to the user. In Go:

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
	bridge.Handle(remove)(w, r)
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

- next-bridge has no middleware, so nothing reminds you of a missing check. Write a [test](testing.md) that calls each private route without a cookie and expects status 401.
- The input is checked before your handler runs. A caller without a session can therefore get a `VALIDATION_ERROR`.
- In a [stream](streaming.md), check before the first chunk. The caller then gets a normal error with its status.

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
	setSession(ctx, id, int(auth.SessionLifetime.Seconds()))
	return bridge.Empty{}, nil
}

func logout(ctx context.Context, _ bridge.Empty) (bridge.Empty, error) {
	if cookie, err := bridge.Request(ctx).Cookie("session"); err == nil {
		if err := auth.EndSession(ctx, cookie.Value); err != nil {
			return bridge.Empty{}, err
		}
	}
	setSession(ctx, "", -1) // the browser deletes the cookie
	return bridge.Empty{}, nil
}

func setSession(ctx context.Context, id string, maxAge int) {
	bridge.Response(ctx).SetCookie(&http.Cookie{
		Name:     "session",
		Value:    id,
		MaxAge:   maxAge,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   os.Getenv("NODE_ENV") != "development",
	})
}
```

In TypeScript:

<!-- source: ts/app/api/session/route.ts#session -->
```ts
import { defineHandler, ErrUnauthorized } from "next-go-bridge/server";
import { z } from "zod";
import { endSession, newSession, sessionLifetime } from "@/lib/sessions";
import { checkPassword } from "@/lib/users";

const options = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV !== "development",
} as const;

export const POST = defineHandler({
  body: z.object({ user: z.string().max(100), password: z.string().max(100) }),
  handler: async function login({ body, res }) {
    const user = await checkPassword(body.user, body.password);
    if (!user) throw ErrUnauthorized.new("The name or the password is wrong");
    res.setCookie("session", await newSession(user), { ...options, maxAge: sessionLifetime });
  },
});

export const DELETE = defineHandler({
  handler: async function logout({ request, res }) {
    const id = request.cookies.get("session")?.value;
    if (id) await endSession(id);
    res.setCookie("session", "", { ...options, maxAge: 0 }); // the browser deletes the cookie
  },
});
```

- The ID must be long and random, such as `rand.Text()` in Go, or `randomBytes(32).toString("hex")` in Node.js. Both are also [safe in a URL](calling-routes.md#cookies-and-headers), which cookie values must be.
- `HttpOnly` hides the cookie from JavaScript in the browser. `Secure` sends it only over HTTPS. `SameSite=Lax` keeps it out of most requests from other sites.
- Delete the session on the server when the user logs out. A copy of the cookie is then worthless.
- next-bridge already rejects `POST`, `PUT`, `PATCH`, and `DELETE` [from other sites](writing-routes.md#requests-from-other-sites). It does not reject `GET`, so a `GET` handler must not change data.

If you call the login from a Client Component, the browser stores the cookie. If you call it from a Server Action, next-bridge [passes the cookie on](calling-routes.md#cookies-and-headers) to the browser.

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

<!-- source: shared/proxy.ts -->
```ts
import { type NextRequest, NextResponse } from "next/server";

/** Only a shortcut to the login page. Every value of the cookie passes, also a wrong one. */
export function proxy(request: NextRequest) {
  if (request.cookies.has("session")) return NextResponse.next();
  return NextResponse.redirect(new URL("/login", request.url));
}

export const config = { matcher: ["/notes"] };
```

This is good for the visitor, but it protects nothing:

- It only sees that there is a cookie. `session=wrong` passes.
- [Direct calls](direct-calls.md) do not go through `proxy.ts`. If the check is only there, they run without any check.
- It is easy to forget a route in the `matcher`.

Keep the routes in `app/api` out of the `matcher` if you can. Next.js [cuts off their bodies after 10 MB](files.md#size-limits) if it matches them.
