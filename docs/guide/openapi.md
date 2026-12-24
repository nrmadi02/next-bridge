# OpenAPI

next-bridge can write an [OpenAPI 3.1](https://spec.openapis.org/oas/v3.1.0) document of your routes, in Go and in TypeScript. Use it for an [API reference](#show-an-api-reference), a [client in another language](#clients-in-other-languages), or a tool such as Postman. Your own app does not need it, because it has `api`.

## Write the document

In the folder with `next.config`:

```bash
npx next-go-bridge openapi
```

This generates the code as `next-go-bridge gen` does, and then writes `openapi.json`. For another file, add its path: `npx next-go-bridge openapi docs/api.json`.

> [!IMPORTANT]
> **The document describes all operations that use next-bridge**, also those that are only for you or for admins, with your comments. Read it before you share it.

- Run the command again after you change a route. `next dev` and `next build` do not do it.
- **Your own changes to the file are lost** when you run it again. [Add them in the route](#serve-it) that serves the document.
- The command only overwrites a file with `"x-generated-by": "next-go-bridge"`, so it never replaces a document that you wrote yourself.
- If a route has an error, also a type error, nothing is written. A wrong type could otherwise leave a hole in the document.
- `Generated openapi.json` goes to stdout, and all notes and errors to stderr. The exit code is 1 if the document was not written.
- Routes in TypeScript need TypeScript 5.9, 6.0, or 7.1 or later in your app. TypeScript 7.0 does not work. An app with only Go routes does not need TypeScript for this.

### Keep it up to date

Commit `openapi.json`. A new clone can then be built, and a review shows how the API changes. In CI, check that nobody forgot to run the command:

```bash
npx next-go-bridge openapi
git diff --exit-code openapi.json
```

The order of everything in the file is fixed, so it only changes if your API, its comments, your Next.js config, or the name or version in `package.json` change. Exclude the file from formatters such as Prettier, because the command writes it in its own format.

After a merge conflict in the file, delete it and run the command again. It does not overwrite a file that it cannot read.

## What is in it

| Part | Content |
|---|---|
| `info` | `name` and `version` from `package.json` |
| `servers` | The `basePath` of your Next.js config, or `/` |
| `operationId` and `tags` | `posts.update` for `api.posts.update()`, with the tag `posts` |
| `parameters`, `requestBody` | The input. A form is `multipart/form-data` |
| `2XX` | The result. The handler chooses the status when it runs, so the document does not name one. Without content, it is `204` |
| `default` | All errors: the [built-in ones](errors.md#built-in-errors) and those of the route, with their `data`. The `code` tells them apart |
| `components.schemas` | Your named types |

- The rules in Go `validate` tags are included if they mean the same in JSON Schema, such as `min`, `max`, `oneof`, and `email`. The others are left out, so the document can allow an input that the server rejects.
- **The rules of a schema in TypeScript are not included**, only its types. `z.string().max(20)` is a string.
- A [stream](streaming.md) is `text/event-stream`. The schema describes the data of one event.
- A [file](files.md) is `application/octet-stream`, because the handler chooses the content type when it runs.
- A type that JSON Schema cannot describe becomes `{}`, which allows everything. The command tells you about it, also if an input in TypeScript has the type `unknown`. This happens with `z.coerce.number()`, so [write](validation.md#in-typescript) `z.coerce.number<number>()`. The result of a handler can be `unknown`, `any` in Go, or `json.RawMessage` on purpose, so there is no note about those.

## Descriptions

Comments become descriptions. In Go, write them above the handler function and above the fields:

<!-- source: go/app/api/books/[id]/route.go#descriptions -->
```go
type GetReq struct {
	// The ISBN, without dashes.
	ID string `path:"id" validate:"len=13"`
}

type Book struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	// In cents.
	Price int32 `json:"price"`
}

// Finds a book that is for sale.
func getById(ctx context.Context, req GetReq) (Book, error) {
	return Book{ID: req.ID, Title: "Book " + req.ID, Price: 1999}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(getById)(w, r)
}
```

In TypeScript, use JSDoc:

<!-- source: ts/app/api/books/[id]/route.ts#descriptions -->
```ts
type Book = {
  id: string;
  title: string;
  /** In cents. */
  price: number;
};

/** Finds a book that is for sale. */
export const GET = defineHandler({
  params: z.object({
    /** The ISBN, without dashes. */
    id: z.string().length(13),
  }),
  handler: async function getById({ params }): Promise<Book> {
    return { id: params.id, title: `Book ${params.id}`, price: 1999 };
  },
});
```

- **The text is copied as it is.** Go comments often start with the name of the function, as in `getById finds a book`. The reader of the document sees that name too.
- In Go, only comments above a declaration count, and not those at the end of its line. Fields of a downloaded module have no description.
- In TypeScript, the comment of the operation can be above `export const GET`, above the option `handler`, or above the function if it is written somewhere else.
- Do not write secrets or internal notes in these comments. The reader of the document sees them.

## Serve it

Do not put the document in `public`, unless everyone may read it. Import it in a route that checks the session. This is `app/openapi.json/route.ts`, for the URL `/openapi.json`:

<!-- source: shared/app/openapi.json/route.ts -->
```ts
import { api } from "@/lib/api.server";
import openapi from "@/openapi.json";

const document = {
  ...openapi,
  components: {
    ...openapi.components,
    securitySchemes: { session: { type: "apiKey", in: "cookie", name: "session" } },
  },
  security: [{ session: [] }],
};

export async function GET() {
  const session = await api.session.current.safe();
  if (!session.ok) {
    const { code, message, status = 500 } = session.error;
    return Response.json({ code, message }, { status });
  }
  return Response.json(document, { headers: { "Cache-Control": "private, no-store" } });
}
```

- `api.session.current` is a route of your own that needs a login, in Go or in TypeScript. It uses the guard from [Authentication](authentication.md#write-a-guard). If only some users may see the document, call a route with a guard for that role.
- next-bridge does not know how your users log in, so that is not in the document. This route adds it as `securitySchemes`. `security` applies to all operations here, also to the login itself.
- This is also the place for other changes, such as a title. They stay when you run the command again.
- A tool that reads the file itself, such as a generator, does not see these changes.
- This handler does not use next-bridge, so it is not in the document.

The import needs the file:

- The first `npx next-go-bridge openapi` works without it, although the route imports it already.
- `next build` stops with `Module not found`, and `tsc` with `TS2307`.
- `next dev` starts. But after a request to `/openapi.json`, all pages show the error until the file exists.

## Show an API reference

next-bridge has no page for this, but these two tools work with it. Both send test requests from your own site. So the requests have the session cookie of the visitor, and pass the check for [requests from other sites](writing-routes.md#requests-from-other-sites). **They are real requests, and change real data.**

Both pages use the same check as the document. This is `lib/require-login.ts`:

<!-- source: shared/lib/require-login.ts -->
```ts
import { redirect } from "next/navigation";
import { api } from "@/lib/api.server";

/** Sends visitors without a session to the login page. */
export async function requireLogin(loginUrl = "/login") {
  const session = await api.session.current.safe();
  if (session.ok) return session.data;
  if (session.error.code === "UNAUTHORIZED") redirect(loginUrl);
  throw session.error;
}
```

If your app has a `basePath` such as `/blog`, write it in front of the URLs in the examples below, as in `/blog/openapi.json`. The route for Scalar also needs `requireLogin("/blog/login")`, because Next.js only adds the `basePath` to a `redirect` in a page, and not in a route. We have not tested the tools with a `basePath`.

### Swagger UI

```bash
npm install swagger-ui-dist
npm install --save-dev @types/swagger-ui-dist
```

A Client Component, for example in `app/swagger/swagger.tsx`:

<!-- source: shared/app/swagger/swagger.tsx -->
```tsx
"use client";

import { useEffect, useRef } from "react";
import { SwaggerUIBundle } from "swagger-ui-dist";
import "swagger-ui-dist/swagger-ui.css";

export function Swagger() {
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    SwaggerUIBundle({ domNode: container.current, url: "/openapi.json" });
  }, []);

  return <div ref={container} />;
}
```

And `app/swagger/page.tsx`:

<!-- source: shared/app/swagger/page.tsx -->
```tsx
import { Suspense } from "react";
import { requireLogin } from "@/lib/require-login";
import { Swagger } from "./swagger";

async function Reference() {
  await requireLogin();
  return <Swagger />;
}

export default function Page() {
  return (
    <Suspense>
      <Reference />
    </Suspense>
  );
}
```

- **Use `swagger-ui-dist`, and not `swagger-ui-react`.** With Turbopack in Next.js 16.5.3, `swagger-ui-react` 5.36.0 fails with `refract is not a function` for every OpenAPI 3.1 document. This is a [known problem](https://github.com/vercel/next.js/issues/86507) of Next.js.
- The page loads nothing from other servers.
- In `next dev`, the document is loaded twice, because React Strict Mode runs effects twice. The page shows it once.
- The button "Authorize" has no effect on the session cookie, because browsers do not let a page set it. Log in to your app instead.

**The package reports its installation.** It depends on `@scarf/scarf`, which has an install script that sends statistics to Scarf: your system, the version of Node.js, and hashes of the name and version of your app. npm 10, Yarn 1, and Bun 1.5 run it by default. npm 12, pnpm 10, and Yarn 4.19 do not. To turn it off for everyone who works on the app, add this to `package.json`:

```json
"scarfSettings": { "enabled": false }
```

The environment variable `SCARF_ANALYTICS=false` does the same on one machine.

### Scalar

```bash
npm install @scalar/nextjs-api-reference
npm install --save-dev --save-exact @scalar/api-reference
mkdir -p public
cp node_modules/@scalar/api-reference/dist/browser/standalone.js public/scalar.js
```

The page is a route, for example in `app/scalar/route.ts`:

<!-- source: shared/app/scalar/route.ts -->
```ts
import { ApiReference } from "@scalar/nextjs-api-reference";
import { requireLogin } from "@/lib/require-login";

const reference = ApiReference({
  url: "/openapi.json",
  cdn: "/scalar.js",
  telemetry: false,
  agent: { disabled: true },
  hideClientButton: true,
  showDeveloperTools: "never",
});

export async function GET() {
  await requireLogin();
  return reference();
}
```

**Keep the option `cdn`.** Without it, the browser loads the script from `cdn.jsdelivr.net`, always in its newest version, which nobody has checked for your app. That script runs on your site with the session of the visitor. The commands above put it into your app instead. Copy the file again after an update of `@scalar/api-reference`.

The other options turn off what can reach Scalar's servers:

| Option | Without it |
|---|---|
| `telemetry: false` | Telemetry is allowed. Version 1.88.0 sent none in our tests |
| `agent: { disabled: true }` | On `localhost`, there is a button "Ask AI" |
| `hideClientButton: true` | The button "Open API Client" opens `client.scalar.com` with the URL of your document |
| `showDeveloperTools: "never"` | On `localhost`, there is a toolbar. Its button "Share" uploads your document to Scalar |

- With these options, the page loads nothing from other servers. It uses the fonts of the system. The link "Powered by Scalar" stays.
- Test requests to your own app go there directly. For a server on another domain in `servers`, Scalar sends them through `proxy.scalar.com`, unless you set `proxyUrl: ""`.
- For each test request, the console of the browser can warn about a `Cookie` header. The session cookie is sent anyway.
- The page contains an inline script. If your Content Security Policy forbids those, give `ApiReference` a `nonce`. We have not tested this.

### Uploads and streams

| | Swagger UI 5.36.0 | Scalar 1.88.0 |
|---|---|---|
| Upload | Works. An optional list of files must get a file too, because Swagger UI otherwise sends the text `string`, and the call fails with a `VALIDATION_ERROR` | Works. Optional fields are off until you turn them on |
| Stream | Shows all events at once, at the end | Shows each event when it arrives |

Both show a stream as text, with the lines `event:` and `data:`.

## Clients in other languages

A generator reads the file, and writes a client. For example, for Go:

```bash
go run github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@v2.9.0 -package api -generate types,client -o api.gen.go openapi.json
```

Or the types for a TypeScript project that does not have your routes, to use with [`openapi-fetch`](https://openapi-ts.dev/openapi-fetch/):

```bash
npx openapi-typescript@7.13.0 openapi.json --output schema.d.ts
```

Our tests call routes in both languages with these two clients: JSON, lists in the query, errors with data, and uploads. Other generators are not tested.

- In the Go client, the result is in `JSON2XX`, and an error in `JSONDefault`. You have to encode a form yourself. The functions for the data of an error have a number in their name, so check the `Code` too.
- In the types of `openapi-typescript`, a file is a `string`. An upload needs a cast and a `bodySerializer` that makes a `FormData`.
- A client outside a browser needs the session cookie or token of a user, as for every call.

## Limitations

- **Catch-all folders.** OpenAPI has no parameter for several segments, so `[...slug]` is one text. Generated clients encode its slashes, and the route then gets one segment.
- If `[id]` and `[...slug]` are in the same folder, the path of `[...slug]` is not in the document, because OpenAPI cannot tell the two apart. The command tells you about it. `api` can still call both.
- `[[...slug]]` becomes two paths, one without the parameter.
- How to log in is not in the document. [Add it yourself](#serve-it).
- Handlers without next-bridge are not in the document.
- All operations are in one document. You cannot leave some out.
- A result can differ from the document where it also differs from the type of `api`:
  - A Go type with constants is an `enum`, but an empty value is sent as `""`.
  - In TypeScript, getters of a class and the properties of a `Uint8Array` are in the type, but not in the JSON. Return a plain object, and a string instead of bytes.
- An input with a fallback, such as `z.string().catch("a")`, is required in the document, although the server also accepts a request without it.
- The data of an error in TypeScript with the type `T | undefined` is described as `T`.
- `format`, such as `email`, is only a note in JSON Schema. A tool that checks it can be stricter than the server.
- Some generators fail if the name of a form field contains a quote or a line break.
