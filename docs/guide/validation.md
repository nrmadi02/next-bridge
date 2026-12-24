# Validation

The server checks the input before your handler runs. If something is wrong, the caller gets a `VALIDATION_ERROR` with status 400 and a list of issues:

```json
{
  "code": "VALIDATION_ERROR",
  "message": "The input is not valid",
  "data": { "issues": [{ "path": "body.title", "message": "must satisfy the rule min=3" }] }
}
```

This is a response from Go. `path` is the same in TypeScript. The text of `message` depends on the language and the schema library. [Errors](errors.md#handle-errors) shows how to read the issues.

Many rules also run [in the browser](#in-the-browser), before a request is sent. The server always checks everything.

## In Go

### Required fields

The type of a field decides if the caller must send it:

| Field in a request | Caller |
|---|---|
| `Title string` | Must send it. `""` is a value, `null` is not |
| `Title string` with `omitempty` in its `json` or `query` tag | Can leave it out |
| `Title *string` | Can leave it out, or send `null` in a body. The field is then `nil` |

If a field is missing or has the wrong type, the rules below do not run. Fields that are not in the struct are ignored.

An array in the query string is never missing, because an empty array sends nothing. The handler gets an empty slice.

### Rules

Rules are in the `validate` tag, and come from [go-playground/validator](https://pkg.go.dev/github.com/go-playground/validator/v10):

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

- All broken rules are reported together.
- Start the tag of an optional field with `omitempty`. Without it, the rules also run if the field is missing. next-bridge warns about this.
- With `omitempty`, a plain field can also have its zero value: a `string` can be `""` although `min=3` follows, and an `int` can be `0` although `min=1` follows. A pointer to `""` or `0` is checked.
- Rules after `dive` apply to the items of a list. Without `dive`, the tags inside the items do not run.
- next-bridge reports an error for a rule that does not exist. You cannot add your own rules to the tag. Use `Validate` for them.

### Rules across fields

Add a method named `Validate` to the request struct:

<!-- source: go/app/api/events/route.go#validate -->
```go
type CreateReq struct {
	Body struct {
		StartsOn string `json:"startsOn" validate:"datetime=2006-01-02"`
		EndsOn   string `json:"endsOn" validate:"datetime=2006-01-02"`
	}
}

func (req CreateReq) Validate() error {
	if req.Body.EndsOn < req.Body.StartsOn {
		return errors.New("the event ends before it starts")
	}
	return nil
}
```

It runs after the other checks. The text of the error is sent to the caller, with an empty `path`.

Write `(req CreateReq)`, and not `(req *CreateReq)`.

`Validate` runs only on the request struct. If the type of `Body`, or a type inside it, has a `Validate` too, call it yourself: `func (r CreateReq) Validate() error { return r.Body.Validate() }`. If the request struct has no `Validate`, next-bridge warns about the methods that it does not call.

## In TypeScript

Everything is in the schemas. Put them in a file next to the route:

<!-- source: ts/app/api/events/schema.ts -->
```ts
import { z } from "zod";

export const createBody = z
  .object({ startsOn: z.iso.date(), endsOn: z.iso.date() })
  .refine((body) => body.endsOn >= body.startsOn, "the event ends before it starts");
```

<!-- source: ts/app/api/events/route.ts -->
```ts
import { defineHandler } from "next-go-bridge/server";
import { createBody } from "./schema";

export const POST = defineHandler({
  body: createBody,
  handler: async function create() {},
});
```

A schema can also be in the route file itself. Then only the server uses it, see [below](#schemas-in-typescript).

Here the `path` of the last rule is `body`, because the rule belongs to the schema of the body.

Values in `params` and `query` arrive as strings. Use `z.coerce.number<number>()` for a number: the type argument makes the caller pass a number. The [coercion of Zod](go-and-typescript.md#differences) accepts more than Go does.

## In the browser

A Client Component does not send an input that the server would reject. The call fails at once, with the same `VALIDATION_ERROR` and the same `path`s. Its `status` is `undefined`, because there was no response. So a form needs only one way to show errors, wherever they were found.

To check an input without sending it, for example while someone types, use `validate`:

<!-- source: shared/examples/validation.ts#validate -->
```ts
const result = await api.posts.update.validate({ id: "42", body: { title } });
const issues = result.ok ? [] : result.error.data.issues;
const titleError = issues.find((issue) => issue.path === "body.title")?.message;
```

`validate` returns a promise. Its result is `{ ok: true }` or `{ ok: false, error }`, like the one of `safe`. If it is ok, the server can still find something that the browser does not check. The `message` of an issue is meant for developers. For your users, choose a text by its `path`.

For React Hook Form, TanStack Form, and other libraries that accept a Standard Schema, use `api.posts.update.schema()`. [Forms](forms.md) has complete examples.

This works if `lib/api.client.ts` passes the generated `validators`:

<!-- source: shared/lib/api.client.ts -->
```ts
import { createClient } from "next-go-bridge/client";
import { manifest } from "../.next-bridge/generated/manifest.client";
import { validators } from "../.next-bridge/generated/manifest.validators";

export const api = createClient(manifest, { validators });
```

`init` writes the file like this. If yours is from an older version, add the import and the option. Without them, only the server checks, there is no `validate` and no `schema`, and the rules and schemas are not part of the browser bundle.

### Rules from Go

| In Go | In the browser |
|---|---|
| Types of fields, required fields, `null`, and the range of integers | Yes |
| `min`, `max`, `len`, `gt`, `gte`, `lt`, `lte`, `oneof`, `uuid`, also after `dive` | Yes |
| `omitempty` in the `validate` tag | Yes |
| `email` | Only that there is an `@` |
| All other rules, and `Validate()` | No |
| Rules on a `float32`, and on fields of an embedded pointer | No |
| The content of a `time.Time`, a `[]byte`, or a type with `UnmarshalText` | No, only that it is a string |

If a rule cannot be repeated exactly, the browser leaves it out. It should never stop an input that the server accepts.

Go does not look inside a list or struct if a rule of the list or struct itself is broken. So if the browser does not know such a rule, as in `validate:"unique,dive,min=2"`, it does not check the items either. `required` is an exception: the browser still checks what is inside.

### Schemas in TypeScript

The browser runs the schemas that a route imports from another file, with all their rules. next-bridge never puts code from `route.ts` into the browser, so it prints an info for a schema that is written there, with the way to move it.

The file with the schema and everything it imports become part of your browser bundle, so they must not contain secrets. next-bridge does not use a schema in the browser, and prints an info, if the file or a local file that it imports

- imports code for the server, such as `server-only` or `node:fs`,
- reads `process.env`, except `NODE_ENV` and names that start with `NEXT_PUBLIC_`.

It does not look inside packages from npm. It follows a package of your workspace if Node.js can find its file with `require.resolve`.

A schema must give the same result in the browser and on the server:

- Keep a check that needs a database in `route.ts`, or do it in the handler.
- Do not depend on the time zone or the clock. `z.coerce.date()` reads `"2030-01-01T03:00"` in the time zone of the visitor. Use `z.iso.datetime()`, which only accepts a time in UTC by default.

If a route has `arrays`, write the list in the route file, as in `arrays: ["tags"]`. Otherwise the browser does not check its `query` or `form`.
