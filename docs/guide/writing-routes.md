# Writing routes

A route is a normal `route.go` or `route.ts` in `app/api` or `src/app/api`. Handlers that do not use next-bridge keep working, and do not appear in `api`.

## Names

The folders and the name of the handler function give the name of the call:

| Route | Handler function | Call |
|---|---|---|
| `app/api/posts` | `list` | `api.posts.list()` |
| `app/api/posts/[id]` | `getById` | `api.posts.getById()` |
| `app/api/user-profile` | `get` | `api.userProfile.get()` |
| `app/api/(admin)/reports` | `create` | `api.reports.create()` |

- A folder such as `[id]` is a parameter, and is not part of the name. Neither are groups such as `(admin)`.
- `GET`, `POST`, `PUT`, `PATCH`, and `DELETE` are supported. One file can have several.
- The handler must have a name. In TypeScript, that is `handler: async function getById() {}`.
- The name is part of your API. If you change it, you have to change its callers.
- A name can be used only once in a namespace. next-bridge reports an error with the file and line if two routes have the same one.
- A URL can have only one route file. A folder cannot have both a `route.go` and a `route.ts`, and `(a)/posts` and `(b)/posts` cannot both have a route file, also if one of them does not use next-bridge. Next.js would fail, so next-bridge reports an error that names both files.

## Input

### In Go

The input is a struct. A tag says where the value of each field comes from:

| Field | Source |
|---|---|
| `` ID string `path:"id"` `` | The `[id]` folder |
| `` Limit *int32 `query:"limit"` `` | The query string |
| A field named `Body` | The JSON body. Its fields use `json` tags |

This route reads the query string:

<!-- source: go/app/api/posts/route.go#list -->
```go
type ListReq struct {
	Tags  []string `query:"tags,omitempty"`
	Limit *int32   `query:"limit" validate:"omitempty,min=1,max=50"`
}

type ListRes struct {
	Items []Item `json:"items"`
}

func list(ctx context.Context, req ListReq) (ListRes, error) {
	var found []Item
	for _, item := range items {
		if req.Limit != nil && len(found) == int(*req.Limit) {
			break
		}
		if !slices.ContainsFunc(req.Tags, func(tag string) bool { return !slices.Contains(item.Tags, tag) }) {
			found = append(found, item)
		}
	}
	return ListRes{Items: found}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(list)(w, r)
}
```

This one reads a body:

<!-- source: go/app/api/posts/route.go#create -->
```go
type Status string

const (
	StatusDraft     Status = "draft"
	StatusPublished Status = "published"
)

type CreateReq struct {
	Body struct {
		Title  string   `json:"title" validate:"min=3,max=100"`
		Status Status   `json:"status" validate:"oneof=draft published"`
		Tags   []string `json:"tags" validate:"max=5,dive,min=1"`
		Note   *string  `json:"note" validate:"omitempty,max=500"`
	}
}

type Created struct {
	ID        string    `json:"id"`
	Title     string    `json:"title"`
	Status    Status    `json:"status"`
	Note      *string   `json:"note"`
	CreatedAt time.Time `json:"createdAt"`
}

func create(ctx context.Context, req CreateReq) (Created, error) {
	post := Created{
		ID:        "43",
		Title:     req.Body.Title,
		Status:    req.Body.Status,
		Note:      req.Body.Note,
		CreatedAt: time.Now(),
	}

	res := bridge.Response(ctx)
	res.Status(http.StatusCreated)
	res.Header().Set("Location", "/posts/"+post.ID)
	return post, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(create)(w, r)
}
```

`Status` can only be `draft` or `published`:

- The `const`s give the type of the caller: `"draft" | "published"`, in the input and in the result.
- `oneof` makes the server check it. **The `const`s alone do not.** Go accepts any text for a type such as `Status`, so without `oneof`, `"deleted"` would reach your handler. next-bridge warns about this.

If you add a value, add it in both places.

A handler without input takes `bridge.Empty`. A handler that returns `bridge.Empty` sends status 204 without a body.

### In TypeScript

The input is described by schemas, from any [Standard Schema](https://standardschema.dev) library, such as Zod or Valibot. The options are `params`, `query`, and `body`.

The same two routes with Zod:

<!-- source: ts/app/api/posts/route.ts#list -->
```ts
export const GET = defineHandler({
  query: z.object({
    tags: z.array(z.string()).optional(),
    // Query values arrive as strings. `<number>` makes the caller pass a number.
    limit: z.coerce.number<number>().int().min(1).max(50).optional(),
  }),
  arrays: ["tags"],
  handler: async function list({ query: { tags = [], limit } }) {
    const found = items.filter((item) => tags.every((tag) => item.tags.includes(tag)));
    return { items: found.slice(0, limit) };
  },
});
```

<!-- source: ts/app/api/posts/route.ts#create -->
```ts
export const POST = defineHandler({
  body: z.object({
    title: z.string().min(3).max(100),
    status: z.enum(["draft", "published"]),
    tags: z.array(z.string().min(1)).max(5),
    note: z.string().max(500).nullish(),
  }),
  handler: async function create({ body, res }) {
    const { title, status, note = null } = body;
    const post = { id: "43", title, status, note, createdAt: new Date() };

    res.status(201);
    res.headers.set("Location", `/posts/${post.id}`);
    return post;
  },
});
```

For a boolean in the query, use `z.union([z.boolean(), z.stringbool()])`. The caller then passes `true` or `false`. `z.coerce.boolean()` would read the text `"false"` as true.

`arrays` names the query parameters that are arrays. `?tags=go` looks the same for one value and for an array with one item, so TypeScript requires it.

A handler that returns nothing sends status 204.

### Catch-all folders

A parameter such as `[...path]` is a list of strings. In Go:

<!-- source: go/app/api/files/[...path]/route.go#catch-all -->
```go
type ReadReq struct {
	Path []string `path:"path"`
}
```

In TypeScript, use `z.array(z.string())`. An encoded slash stays in its item, so `["a/b", "c"]` arrives as two items. For `[[...path]]`, the list can be empty.

## Types

In Go, the types of the caller come from your structs:

| Go | TypeScript |
|---|---|
| `string`, `bool` | `string`, `boolean` |
| Integers and floats | `number`. An `int64` or `uint64` gives a warning, because a `number` cannot hold every value |
| An integer with `` `json:"id,string"` `` | `string` |
| `time.Time`, `[]byte` | `string`: RFC 3339, base64 |
| `[]T`, `map[string]T` | `T[]`, `Record<string, T>`. A `nil` value is sent as `[]` or `{}` |
| `*T` | `T \| null`. In a request, also optional |
| `T` with `omitempty` | Optional |
| `string` with `` `validate:"oneof=a b"` `` | `"a" \| "b"` |
| A named `string` type with `const`s | A union of their values, as in [the example above](#in-go). In a request, it also needs `oneof` |
| An embedded struct | Its fields are part of the outer type |
| `any`, `json.RawMessage` | `unknown` |

next-bridge reports an error for a type that it cannot convert.

In TypeScript, the result has the type that arrives after JSON: a `Date` is a `string`, and a property that can be `undefined` is optional.

## The request and the response

`bridge.Request(ctx)` and `request` give the HTTP request, for example to read a cookie:

<!-- source: go/app/api/theme/route.go#current -->
```go
func current(ctx context.Context, _ bridge.Empty) (Theme, error) {
	cookie, err := bridge.Request(ctx).Cookie("theme")
	return Theme{Dark: err == nil && cookie.Value == "dark"}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(current)(w, r)
}
```

<!-- source: ts/app/api/theme/route.ts#current -->
```ts
import { defineHandler } from "next-go-bridge/server";

export const GET = defineHandler({
  handler: async function current({ request }) {
    return { dark: request.cookies.get("theme")?.value === "dark" };
  },
});
```

`bridge.Response(ctx)` and `res` set the status, headers, and cookies. They are only sent if the handler succeeds. The status must be between 200 and 299.

<!-- source: go/app/api/theme/route.go#save -->
```go
type SaveReq struct {
	Body Theme
}

func save(ctx context.Context, req SaveReq) (bridge.Empty, error) {
	value := "light"
	if req.Body.Dark {
		value = "dark"
	}
	bridge.Response(ctx).SetCookie(&http.Cookie{Name: "theme", Value: value, MaxAge: 365 * 24 * 60 * 60})
	return bridge.Empty{}, nil
}

func PUT(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(save)(w, r)
}
```

<!-- source: ts/app/api/theme/route.ts#save -->
```ts
export const PUT = defineHandler({
  body: z.object({ dark: z.boolean() }),
  handler: async function save({ body, res }) {
    res.setCookie("theme", body.dark ? "dark" : "light", { maxAge: 365 * 24 * 60 * 60 });
  },
});
```

A route is a public URL. Check who is calling, and what that user can do. [Authentication](authentication.md) shows how, with a guard and a session cookie, and [Testing](testing.md) how to test it.

## Options

| Go | TypeScript | Meaning |
|---|---|---|
| `bridge.Before(guard)` | `before` | A [guard](authentication.md#write-a-guard) that checks the caller before the input is read |
| `bridge.WithErrors(...)` | `errors` | The [errors](errors.md) of this route |
| `bridge.MaxBodySize(bytes)` | `maxBodySize` | The largest body. The default is 1 MB for JSON, and [10 MB for a form](files.md#size-limits) |
| `bridge.TrustedOrigins(...)` | `trustedOrigins` | Other sites that can send `POST`, `PUT`, `PATCH`, and `DELETE`. It does not set CORS headers |

<!-- source: go/app/api/reports/route.go#options -->
```go
func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(create,
		bridge.WithErrors(ErrBusy),
		bridge.MaxBodySize(64*1024),
		bridge.TrustedOrigins("https://admin.example.com"),
	)(w, r)
}
```

<!-- source: ts/app/api/reports/route.ts#options -->
```ts
const ErrBusy = defineError("REPORTS_BUSY", 503);

export const POST = defineHandler({
  body: z.object({ name: z.string() }),
  errors: [ErrBusy],
  maxBodySize: 64 * 1024,
  trustedOrigins: ["https://admin.example.com"],
  handler: async function create({ body }) {
    if (body.name === "busy") throw ErrBusy.new("Try again later");
    return { name: body.name };
  },
});
```

If your app has a `proxy.ts` that matches the route, Next.js cuts a body after 10 MB. The call then fails with `BAD_REQUEST`. For a larger body, also raise `experimental.proxyClientMaxBodySize` in your Next.js config.

## Requests from other sites

A `POST`, `PUT`, `PATCH`, or `DELETE` request from a page on another site gets a `CROSS_ORIGIN_REQUEST` error. A `GET` request does not. **A `GET` handler must not change data**, because any site can call it with the cookies of your visitor.

## Go modules

Put code that several routes share in a package of your app, such as `internal/notes`, and import it with the name of the module in your `go.mod`. In `next dev`, each `route.go` is a process of its own, so such a package cannot share variables between routes, not even a `sync.Mutex`.

Add Go modules with `go get`, and not with `go mod tidy`. See [Limitations](limitations.md#setup-and-build).
