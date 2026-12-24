# Refresh tokens

**Most apps do not need this page.** A [session cookie](authentication.md#log-in-and-out) is simpler, and you can end a session at any time. Use a refresh token if a login gives you a token that is valid only for some minutes, for example because other services accept it without asking your database.

next-bridge has no function for this. This page is a recipe: copy it, and put your own database into it. CI runs it in a browser, with the routes in Go and in TypeScript.

## How it works

| Cookie | Lifetime | Used for |
|---|---|---|
| `access_token` | 15 minutes | Every request. It says who the user is |
| `refresh_token` | Until the login ends, here 30 days | Only to get two new tokens |

- Both cookies are `HttpOnly`, so JavaScript in the browser cannot read them.
- The cookie of the access token has the lifetime of the token. A missing cookie means that it is time for new tokens.
- A refresh token is **replaced each time it is used**. If someone uses the old one later, it may be stolen, so the whole login ends.
- The old one still works for **10 seconds**. Two tabs, or two pages that open together, can send the same token at the same time. Without this grace period, the slower one would log the user out.

Two places renew the tokens: [the client in the browser](#in-the-browser), and [`proxy.ts`](#in-server-components) for pages.

## Store the tokens

In Go, for example in `internal/tokens/tokens.go`:

<!-- source: go/internal/tokens/tokens.go#tokens -->
```go
// Package tokens creates, renews, and revokes the tokens of a login.
package tokens

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"sync"
	"time"

	"example.com/docs/internal/auth"
)

var (
	accessLifetime = 15 * time.Minute
	loginLifetime  = 30 * 24 * time.Hour // then the user must log in again
	gracePeriod    = 10 * time.Second
)

// Tokens are for the cookies of the user. Do not write them to a log.
type Tokens struct {
	Access, Refresh               string
	AccessLifetime, LoginLifetime time.Duration
}

type login struct {
	user    auth.User
	expires time.Time
}

type accessToken struct {
	login   string
	expires time.Time
}

type refreshToken struct {
	login    string
	replaced time.Time // zero until the token, or another one of the same age, is used
}

type hash = [sha256.Size]byte

// Use a database here. Its tables have the same fields. Only the hash of a token is stored.
var (
	mu            sync.Mutex
	logins        = map[string]login{}
	accessTokens  = map[hash]accessToken{}
	refreshTokens = map[hash]refreshToken{}
)

func hashOf(token string) hash { return sha256.Sum256([]byte(token)) }

// Start begins a new login. Check the password first.
func Start(_ context.Context, user auth.User) (Tokens, error) {
	mu.Lock()
	defer mu.Unlock()
	id := rand.Text()
	logins[id] = login{user, time.Now().Add(loginLifetime)}
	return issue(id), nil
}

// Renew replaces a refresh token. It returns false if the user has to log in again.
// In a database, all of this is one transaction that first locks the row of the login.
func Renew(_ context.Context, refresh string) (Tokens, bool, error) {
	mu.Lock()
	defer mu.Unlock()
	now := time.Now()
	used, known := refreshTokens[hashOf(refresh)]
	current, active := logins[used.login]
	if !known || !active || !now.Before(current.expires) {
		return Tokens{}, false, nil
	}
	if !used.replaced.IsZero() && now.Sub(used.replaced) > gracePeriod {
		// Two callers have this token, and one of them may have stolen it. So the login ends for both.
		delete(logins, used.login)
		return Tokens{}, false, nil
	}
	if used.replaced.IsZero() {
		for key, other := range refreshTokens {
			if other.login == used.login && other.replaced.IsZero() {
				other.replaced = now
				refreshTokens[key] = other
			}
		}
	}
	return issue(used.login), true, nil
}

// End ends the login that a refresh token belongs to. All of its tokens stop working.
func End(_ context.Context, refresh string) error {
	mu.Lock()
	defer mu.Unlock()
	delete(logins, refreshTokens[hashOf(refresh)].login)
	return nil
}

// FindUser returns the user that an access token belongs to.
func FindUser(_ context.Context, access string) (auth.User, bool, error) {
	mu.Lock()
	defer mu.Unlock()
	now := time.Now()
	token, known := accessTokens[hashOf(access)]
	current, active := logins[token.login]
	if !known || !active || !now.Before(token.expires) || !now.Before(current.expires) {
		return auth.User{}, false, nil
	}
	return current.user, true, nil
}

// issue creates new tokens for a login. The caller holds the lock.
func issue(id string) Tokens {
	tokens := Tokens{
		Access:         rand.Text(),
		Refresh:        rand.Text(),
		AccessLifetime: accessLifetime,
		LoginLifetime:  time.Until(logins[id].expires),
	}
	accessTokens[hashOf(tokens.Access)] = accessToken{id, time.Now().Add(accessLifetime)}
	refreshTokens[hashOf(tokens.Refresh)] = refreshToken{login: id}
	return tokens
}
```

In TypeScript, for example in `lib/tokens.ts`:

<!-- source: ts/lib/tokens.ts#tokens -->
```ts
import { createHash, randomBytes } from "node:crypto";
import type { User } from "./users";

/** In seconds. */
export const lifetimes = {
  access: 15 * 60,
  login: 30 * 24 * 60 * 60, // then the user must log in again
  grace: 10,
};

/** For the cookies of the user. Do not write them to a log. */
export type Tokens = { access: string; refresh: string; accessLifetime: number; loginLifetime: number };

type Login = { user: User; expires: number };
type AccessToken = { login: string; expires: number };
/** `replaced` is set when the token, or another one of the same age, is used. */
type RefreshToken = { login: string; replaced?: number };
type Store = { logins: Map<string, Login>; access: Map<string, AccessToken>; refresh: Map<string, RefreshToken> };

/** Use a database here. Its tables have the same fields. Only the hash of a token is stored. */
const shared = globalThis as typeof globalThis & { tokens?: Store };
export const store: Store = (shared.tokens ??= { logins: new Map(), access: new Map(), refresh: new Map() });

const newToken = () => randomBytes(32).toString("hex");
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

/** Begins a new login. Check the password first. */
export async function startLogin(user: User): Promise<Tokens> {
  const id = newToken();
  store.logins.set(id, { user, expires: Date.now() + lifetimes.login * 1000 });
  return issue(id);
}

/**
 * Replaces a refresh token. Returns undefined if the user has to log in again.
 * Nothing else runs in between, because there is no `await`. In a database, all of this is one
 * transaction that first locks the row of the login.
 */
export async function renewTokens(refresh: string): Promise<Tokens | undefined> {
  const now = Date.now();
  const used = store.refresh.get(hashOf(refresh));
  const login = used && store.logins.get(used.login);
  if (!login || login.expires <= now) return undefined;

  if (used.replaced !== undefined && now - used.replaced > lifetimes.grace * 1000) {
    // Two callers have this token, and one of them may have stolen it. So the login ends for both.
    store.logins.delete(used.login);
    return undefined;
  }
  if (used.replaced === undefined) {
    for (const other of store.refresh.values()) {
      if (other.login === used.login) other.replaced ??= now;
    }
  }
  return issue(used.login);
}

/** Ends the login that a refresh token belongs to. All of its tokens stop working. */
export async function endLogin(refresh: string): Promise<void> {
  const token = store.refresh.get(hashOf(refresh));
  if (token) store.logins.delete(token.login);
}

/** Returns the user that an access token belongs to. */
export async function findUser(access: string): Promise<User | undefined> {
  const now = Date.now();
  const token = store.access.get(hashOf(access));
  const login = token && store.logins.get(token.login);
  return login && token.expires > now && login.expires > now ? login.user : undefined;
}

function issue(id: string): Tokens {
  const [access, refresh, now] = [newToken(), newToken(), Date.now()];
  store.access.set(hashOf(access), { login: id, expires: now + lifetimes.access * 1000 });
  store.refresh.set(hashOf(refresh), { login: id });
  const loginLifetime = Math.floor((store.logins.get(id)!.expires - now) / 1000);
  return { access, refresh, accessLifetime: lifetimes.access, loginLifetime };
}
```

The examples keep everything in memory. **Use a database.** In `next dev`, each `route.go` is a process of its own, and a restart would log everyone out. When you change the code:

- **Store only the hash of a token.** Someone who can read your database then cannot use the tokens. SHA-256 is enough here, because the tokens are long and random. It is not enough for passwords.
- **Renew in one transaction, and lock the row of the login first.** Otherwise two requests can both see a token that is not used yet.
- **Save the end of a login, also if the request fails.** The caller gets an `UNAUTHORIZED`, but the transaction must not be rolled back.
- Keep the replaced tokens until the login ends. Without them, you do not notice that one is used again. Delete the logins that have ended from time to time.

If your access token is a signed token, such as a JWT, create it with a library, and check it there instead of in the database. It then stays valid until it expires, also after a logout. Keep its lifetime short.

## The guard and the cookies

The [guard](authentication.md#write-a-guard) reads the access token. Use it in your routes as before. In Go:

<!-- source: go/internal/tokens/cookies.go#cookies -->
```go
package tokens

import (
	"context"
	"net/http"
	"os"
	"time"

	"example.com/docs/internal/auth"
	bridge "github.com/nrmadi02/next-bridge/go"
)

// RequireUser returns the user who sent the request, or an UNAUTHORIZED error.
var RequireUser = bridge.DefineGuard(requireUser)

func requireUser(ctx context.Context) (auth.User, error) {
	cookie, err := bridge.Request(ctx).Cookie("access_token")
	if err != nil {
		return auth.User{}, bridge.Unauthorized("You are not logged in")
	}
	user, found, err := FindUser(ctx, cookie.Value)
	if err != nil {
		return auth.User{}, err
	}
	if !found {
		return auth.User{}, bridge.Unauthorized("You are not logged in")
	}
	return user, nil
}

// SetCookies sends the tokens to the browser. A cookie disappears when its token expires.
func SetCookies(ctx context.Context, tokens Tokens) {
	setCookie(ctx, "access_token", tokens.Access, tokens.AccessLifetime)
	setCookie(ctx, "refresh_token", tokens.Refresh, tokens.LoginLifetime)
}

// DeleteCookies removes the tokens from the browser.
func DeleteCookies(ctx context.Context) {
	setCookie(ctx, "access_token", "", -time.Second)
	setCookie(ctx, "refresh_token", "", -time.Second)
}

func setCookie(ctx context.Context, name, value string, lifetime time.Duration) {
	bridge.Response(ctx).SetCookie(&http.Cookie{
		Name:     name,
		Value:    value,
		MaxAge:   int(lifetime.Seconds()),
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   os.Getenv("NODE_ENV") != "development",
	})
}
```

In TypeScript, for example in `lib/token-cookies.ts`:

<!-- source: ts/lib/token-cookies.ts#cookies -->
```ts
import { defineGuard, ErrUnauthorized, type HandlerResponse } from "next-go-bridge/server";
import { findUser, type Tokens } from "./tokens";

/** Returns the user who sent the request, or throws an UNAUTHORIZED error. */
export const requireUser = defineGuard(async (request) => {
  const token = request.cookies.get("access_token")?.value;
  const user = token && (await findUser(token));
  if (!user) throw ErrUnauthorized.new("You are not logged in");
  return user;
});

const options = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV !== "development",
} as const;

/** Sends the tokens to the browser. A cookie disappears when its token expires. */
export function setCookies(res: HandlerResponse, tokens: Tokens) {
  res.setCookie("access_token", tokens.access, { ...options, maxAge: tokens.accessLifetime });
  res.setCookie("refresh_token", tokens.refresh, { ...options, maxAge: tokens.loginLifetime });
}

/** Removes the tokens from the browser. */
export function deleteCookies(res: HandlerResponse) {
  res.setCookie("access_token", "", { ...options, maxAge: 0 });
  res.setCookie("refresh_token", "", { ...options, maxAge: 0 });
}
```

## The routes

One folder, `app/api/auth`, has the login, the refresh, and the logout. In Go:

<!-- source: go/app/api/auth/route.go#auth -->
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
	started, err := tokens.Start(ctx, user)
	if err != nil {
		return bridge.Empty{}, err
	}
	tokens.SetCookies(ctx, started)
	return bridge.Empty{}, nil
}

func refresh(ctx context.Context, _ bridge.Empty) (bridge.Empty, error) {
	cookie, err := bridge.Request(ctx).Cookie("refresh_token")
	if err != nil {
		return bridge.Empty{}, bridge.Unauthorized("Log in again")
	}
	renewed, ok, err := tokens.Renew(ctx, cookie.Value)
	if err != nil {
		return bridge.Empty{}, err
	}
	if !ok {
		return bridge.Empty{}, bridge.Unauthorized("Log in again")
	}
	tokens.SetCookies(ctx, renewed)
	return bridge.Empty{}, nil
}

func logout(ctx context.Context, _ bridge.Empty) (bridge.Empty, error) {
	if cookie, err := bridge.Request(ctx).Cookie("refresh_token"); err == nil {
		if err := tokens.End(ctx, cookie.Value); err != nil {
			return bridge.Empty{}, err
		}
	}
	tokens.DeleteCookies(ctx)
	return bridge.Empty{}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(login)(w, r)
}

func PUT(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(refresh)(w, r)
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(logout)(w, r)
}
```

In TypeScript:

<!-- source: ts/app/api/auth/route.ts#auth -->
```ts
import { defineHandler, ErrUnauthorized } from "next-go-bridge/server";
import { z } from "zod";
import { deleteCookies, setCookies } from "@/lib/token-cookies";
import { endLogin, renewTokens, startLogin } from "@/lib/tokens";
import { checkPassword } from "@/lib/users";

export const POST = defineHandler({
  body: z.object({ user: z.string().max(100), password: z.string().max(100) }),
  handler: async function login({ body, res }) {
    const user = await checkPassword(body.user, body.password);
    if (!user) throw ErrUnauthorized.new("The name or the password is wrong");
    setCookies(res, await startLogin(user));
  },
});

export const PUT = defineHandler({
  handler: async function refresh({ request, res }) {
    const token = request.cookies.get("refresh_token")?.value;
    const tokens = token && (await renewTokens(token));
    if (!tokens) throw ErrUnauthorized.new("Log in again");
    setCookies(res, tokens);
  },
});

export const DELETE = defineHandler({
  handler: async function logout({ request, res }) {
    const token = request.cookies.get("refresh_token")?.value;
    if (token) await endLogin(token);
    deleteCookies(res);
  },
});
```

- These routes have no guard. The caller has no valid access token when it needs them.
- The tokens are only in the cookies, and never in the result or in a URL. Do not write cookies or request headers to your log.
- The logout ends the login on the server. A copy of the tokens is then worthless.
- next-bridge already rejects these requests [from other sites](writing-routes.md#requests-from-other-sites).

## In the browser

Change `lib/api.client.ts`. After a 401, this client renews the tokens and sends the request again:

<!-- source: shared/lib/api.renew.ts -->
```ts
import { createClient } from "next-go-bridge/client";
import { manifest } from "../.next-bridge/generated/manifest.client";
import { validators } from "../.next-bridge/generated/manifest.validators";

let renewal: Promise<boolean> | undefined;
let renewals = 0;

export const api = createClient(manifest, {
  validators,
  fetch: async (request) => {
    const before = renewals;
    const copy = request.clone(); // the body of a request can be read only once
    const response = await fetch(request);
    if (response.status !== 401 || isAuth(request)) return response;

    // If the tokens are new since the request was sent, it only has to be sent again.
    if (before === renewals) {
      // Calls that fail at the same time wait for the same renewal.
      renewal ??= renew().finally(() => (renewal = undefined));
      if (!(await renewal)) return response; // so the call fails with UNAUTHORIZED
    }
    return fetch(copy);
  },
});

/** A wrong password is a 401 too, and so is a refresh token that has ended. New tokens do not help there. */
const isAuth = (request: Request) => /\/api\/auth\/?$/.test(new URL(request.url).pathname);

/** Returns false if the user has to log in again. */
async function renew(): Promise<boolean> {
  const result = await api.auth.refresh.safe();
  if (result.ok) renewals++;
  else if (result.error.code !== "UNAUTHORIZED") throw result.error; // for example without a network
  return result.ok;
}
```

- Calls that fail at the same time share one renewal.
- Each request is sent again at most once. If the tokens cannot be renewed, the call fails with `UNAUTHORIZED`. Then open the login page.
- If the server cannot be reached, the call fails with `NETWORK_ERROR`. The user is still logged in.
- The requests to `/api/auth` never start a renewal. If your login has another path, change `isAuth`.

## In Server Components

A Server Component cannot set cookies, so the tokens must be new before the page renders. This `proxy.ts` does that:

<!-- source: shared/lib/proxy.tokens.ts -->
```ts
import { type NextRequest, NextResponse } from "next/server";

/** Renews the tokens before the page renders, because a Server Component cannot set cookies. */
export async function proxy(request: NextRequest) {
  const token = request.cookies.get("refresh_token")?.value;
  if (!token || request.cookies.has("access_token")) return NextResponse.next();

  // The address is never from the request: with a forged one, the token would go to another server.
  const base = process.env.NEXT_BRIDGE_URL?.replace(/\/+$/, "") || `http://127.0.0.1:${process.env.PORT || 3000}`;
  let renewed: Response;
  try {
    renewed = await fetch(`${base}${request.nextUrl.basePath}/api/auth`, {
      method: "PUT",
      headers: { Cookie: `refresh_token=${encodeURIComponent(token)}` },
      redirect: "manual",
      cache: "no-store",
    });
  } catch (error) {
    console.error("The tokens were not renewed", error);
    return NextResponse.next(); // the page then finds no user
  }

  const cookies = new NextResponse(null, { headers: renewed.headers }).cookies.getAll();
  for (const { name, value } of cookies) request.cookies.set(name, value); // for the page or the route
  const response = NextResponse.next({ request: { headers: request.headers } });
  for (const cookie of cookies) response.cookies.set(cookie); // for the browser
  response.headers.set("Cache-Control", "private, no-store"); // a CDN must not store the tokens
  return response;
}

/** The pages that need the user, and the routes that a link opens. Never /api/auth, which would call itself. */
export const config = { matcher: ["/account/:path*", "/api/account/export"] };
```

- List the pages that need the user in `matcher`. If you also have [another check](authentication.md#proxyts-is-not-enough) in `proxy.ts`, combine the two, because an app has only one such file.
- **Never let the `matcher` include `/api/auth`.** The request to renew the tokens would then start another one.
- The address of the app follows the same rule as [the server client](calling-routes.md#on-the-server): `NEXT_BRIDGE_URL`, or `127.0.0.1` with the port of the app. Do not use `request.url` or the `Host` header. Anyone can send a wrong one, and your app would send the refresh token to that server.
- The server client cannot do this. Its cookies would reach the browser, but not the page.
- Next.js lets a CDN store a static page. The `Cache-Control` header prevents that for a response that has tokens in it.
- With `trailingSlash: true` in your Next.js config, write `/api/auth/`.

The page itself stays [as it was](authentication.md#use-it-in-a-server-component). If the tokens cannot be renewed, its call fails with `UNAUTHORIZED`, and it redirects to the login page.

### Links to downloads

A plain link, such as `<a href={api.account.export.download.url()}>`, does not use the client in the browser. If the access token has expired, the visitor sees the JSON of the error. To prevent it, add the route of the download to the `matcher`, as above. The route then gets the new tokens, both in Go and in TypeScript.

This works because `proxy.ts` also changes the cookies of the request. With `response.cookies.set` alone, the page sees the new tokens, but a route does not.

Add only `GET` routes without a large body. Next.js [cuts off bodies after 10 MB](files.md#size-limits) in routes that the `matcher` includes.

## What to know

- If the answer to a refresh gets lost, the browser keeps the old token. After the grace period, the user must log in again. This happens if the network fails, but also if the visitor opens another page or closes the tab in the moment in which `proxy.ts` renews the tokens. A longer grace period does not help much, because the visitor may only come back after hours.
- Someone who steals a refresh token can use it until the user's browser renews its own. Then one of the two uses a token that was replaced, and the login ends for both. If the user does not come back, nobody notices until the login ends.
- If another service gives you the tokens, your refresh route sends the refresh token to that service. Check if it accepts a token twice for some seconds. If it does not, several tabs can log the user out.
