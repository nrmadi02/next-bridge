# Direct calls

> [!WARNING]
> A direct call skips `proxy.ts`, and the `rewrites` and `headers` of your Next.js config. If `proxy.ts` is the only place that checks who is logged in, a direct call runs without any check. **Before you turn this on, make sure that every handler in a `route.ts` checks by itself who may call it.**

A direct call runs the handler of a `route.ts` inside the server, without an HTTP request. It works for calls with the server client, in Server Components, Server Actions, and Route Handlers. It is off by default.

The input checks, the results, the errors, the streams, and the way to cancel a call stay the same, except for the [differences](#differences-from-http) below. Calls to a `route.go` still use HTTP.

## Check the caller in the handler

Read the cookies and headers from `request`:

<!-- source: ts/app/api/account/route.ts#current -->
```ts
import { defineHandler, ErrUnauthorized } from "next-go-bridge/server";
import { sessions } from "@/lib/sessions";

export const GET = defineHandler({
  handler: async function current({ request }) {
    const session = sessions.get(request.cookies.get("session")?.value ?? "");
    if (!session) throw ErrUnauthorized.new("You are not logged in");
    return { user: session.user };
  },
});
```

Do not use `cookies()` or `headers()` from `next/headers` in the handler. In a direct call, `headers()` has the headers of the page that the visitor opened, and not the ones that the call sends. `request` is right in both cases: it has the [forwarded headers](calling-routes.md#cookies-and-headers) and those of the `headers` option, and no cookies of the visitor with `forward: false`.

## Turn it on

Pass the generated table of routes to the client. In the `lib/api.server.ts` that `init` creates, uncomment `direct` and its import. The file then does the same as this one:

<!-- source: ts/lib/api.server.ts -->
```ts
import { createServerClient } from "next-go-bridge/client/server";
import { direct } from "../.next-bridge/generated/manifest.direct";
import { manifest } from "../.next-bridge/generated/manifest.server";

export const api = createServerClient(manifest, { direct });
```

The calls themselves do not change.

Every page that imports this file has the code of all your `route.ts` files in its server bundle, although a file is only loaded when it is called. This makes serverless functions larger. To limit it, create the client with `direct` in a second file, and import that file only where you need it.

## Calls that still use HTTP

With `direct`, next-bridge still sends an HTTP request for:

- Routes in Go
- Calls with the option `next`, or a `cache` other than `no-store`, because `fetch` does the [caching](calling-routes.md#caching)
- Routes that export `runtime = "edge"`, or `dynamic` with the value `"force-static"` or `"error"`
- `GET` routes that export `generateStaticParams`, or a `revalidate` other than 0
- Calls in `"use cache"`, `unstable_cache`, `generateStaticParams`, `after()` of a page, and pages with `dynamic = "force-static"`

So keep the [address of your app](calling-routes.md#on-the-server) correct, also if you turn on direct calls.

## Pages become dynamic

A direct call runs when a visitor opens the page, never during `next build`. As with other calls that are not cached, the page becomes dynamic, and with Cache Components the component must be inside [`<Suspense>`](calling-routes.md#suspense). This is also true with `forward: false`.

## Cookies

Set cookies with `res.setCookie`, as in [Writing routes](writing-routes.md#the-request-and-the-response). They then behave as they do over HTTP:

- In a Server Action or a Route Handler, the cookie reaches the browser, and the next call sends it.
- While a Server Component renders, the cookie is ignored, with a warning in development.

`cookies().set` from `next/headers` is different. In a direct call it fails while a Server Component renders. In a Server Action the cookie reaches the browser, but it is not in the `headers` that `withMeta` returns.

## Variables of a module

A variable at the top level of a module, such as a cache or a pool of database connections, exists twice: once for HTTP, and once for direct calls. Keep it on `globalThis` if there must be only one:

<!-- source: ts/lib/sessions.ts -->
```ts
type Session = { user: string };

const shared = globalThis as typeof globalThis & { sessions?: Map<string, Session> };

export const sessions: Map<string, Session> = (shared.sessions ??= new Map());
```

## Differences from HTTP

- With a `proxy.ts` that matches the route, HTTP [cuts off a body after 10 MB](files.md#size-limits). A direct call passes it on completely.
- If a `route.ts` cannot be loaded, for example because a module that it imports throws, the call fails with `INTERNAL_SERVER_ERROR`. Over HTTP, it fails with `INVALID_RESPONSE`.
- With Cache Components, Next.js can store the result of a `GET` that reads nothing from the request during the build. A direct call runs the handler each time.
- `revalidatePath` and `revalidateTag` in a handler fail while a Server Component renders. They work in a Server Action.
- React combines equal `GET` requests while it renders a page. Two equal direct calls run the handler twice.
- Headers about the connection are missing, such as `connection`, `accept-encoding`, and `content-length` in the request, and `date` and `vary` in the response.
