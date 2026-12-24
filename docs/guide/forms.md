# Forms

`call.schema()` lets a form library use the rules of a route, so you do not write them a second time. It works the same for routes in Go and TypeScript. This page has examples for [React Hook Form](#react-hook-form) and [TanStack Form](#tanstack-form), and one [without a library](#without-a-library), which is enough for a small form.

`schema()` returns a [Standard Schema](https://standardschema.dev). It needs the `validators` in [`lib/api.client.ts`](validation.md#in-the-browser), and works only in the browser. In TypeScript, put the schemas of the route in [a file of their own](validation.md#schemas-in-typescript), otherwise only the server checks them.

## The values are the input of the call

The form holds the whole input of the call, and not only its `body`:

```text
{ id: "1", body: { name: "Lamp", price: 20 } }
```

- You can pass the values to the call as they are.
- The `path` of an issue, such as `body.name`, is also the name of the field, wherever the issue was found.
- A JSON body, a query, and an upload work in the same way.
- A path parameter is a default value. It needs no visible input.

## React Hook Form

```bash
npm install react-hook-form @hookform/resolvers @standard-schema/spec
```

With pnpm, `@standard-schema/spec` is required. Without it, the input in `handleSubmit` has the type `unknown`.

### Change data

This route changes a product. In Go:

<!-- source: go/app/api/products/[id]/route.go#update -->
```go
type UpdateReq struct {
	ID   string `path:"id"`
	Body struct {
		Name  string `json:"name" validate:"min=3,max=60"`
		Price int    `json:"price" validate:"min=1"`
	}
}

func update(ctx context.Context, req UpdateReq) (Product, error) {
	return Product{ID: req.ID, Name: req.Body.Name, Price: req.Body.Price}, nil
}
```

In TypeScript, with the schema in `schema.ts`:

<!-- source: ts/app/api/products/schema.ts#update -->
```ts
import { z } from "zod";
export const updateBody = z.object({
  name: z.string().min(3).max(60),
  price: z.number().int().min(1),
});
```

The form gets the product from a Server Component:

<!-- source: shared/app/products/edit/edit-product.tsx -->
```tsx
"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import type { InferInput, InferOutput } from "next-go-bridge/client";
import { type FieldPath, useForm } from "react-hook-form";
import { api } from "@/lib/api.client";
import { Field } from "../field";
import { hasInput, messageOf } from "../messages";

type Product = InferOutput<typeof api.products.getById>;
type Input = InferInput<typeof api.products.update>;

const resolver = standardSchemaResolver(api.products.update.schema({ message: messageOf }));

export function EditProduct({ product }: { product: Product }) {
  const { register, handleSubmit, setError, formState } = useForm({
    resolver,
    mode: "onChange",
    defaultValues: { id: product.id, body: { name: product.name, price: product.price } },
  });
  const { errors, isSubmitting, isSubmitSuccessful } = formState;

  const save = handleSubmit(async (input) => {
    const result = await api.products.update.safe(input);
    if (result.ok) return;
    if (result.error.code !== "VALIDATION_ERROR") return setError("root", { message: "The product was not saved" });
    for (const issue of result.error.data.issues) {
      const name = hasInput(issue.path) ? (issue.path as FieldPath<Input>) : "root";
      setError(name, { message: messageOf(issue) ?? issue.message });
    }
  });

  return (
    <form onSubmit={save} noValidate>
      <Field label="Name" problem={errors.body?.name?.message} {...register("body.name")} />
      <Field
        label="Price"
        type="number"
        problem={errors.body?.price?.message}
        {...register("body.price", { valueAsNumber: true })}
      />
      <button disabled={isSubmitting}>Save</button>
      <p role="status">{errors.root?.message ?? (isSubmitSuccessful && "Saved")}</p>
    </form>
  );
}
```

- The resolver checks the input before your function runs. It finds all problems at once, and sends nothing. With `mode: "onChange"`, it also runs while someone types.
- The server can find [more problems](validation.md#rules-from-go). `setError` shows them at the same fields.
- Some issues have no input to show them: those without a `path`, and those about a value such as `id`. `hasInput` finds them, and the form shows them in `errors.root`. The resolver uses it for an issue without a `path`, too.
- Disable the button while `isSubmitting` is true, so that a second click does not send the form again.
- Use `noValidate`. Otherwise the browser can stop the form with its own message before the resolver runs, for example for `1.5` in a number input.

`Field` is a small component of the example. `aria-describedby` connects the problem with its input:

<!-- source: shared/app/products/field.tsx -->
```tsx
import { type ComponentProps, useId } from "react";

type FieldProps = ComponentProps<"input"> & { label: string; problem: string | undefined };

/** An input with its label and its problem. */
export function Field({ label, problem, ...input }: FieldProps) {
  const id = useId();
  return (
    <div>
      <label>
        {label} <input {...input} aria-invalid={problem !== undefined} aria-describedby={id} />
      </label>
      <span id={id}>{problem}</span>
    </div>
  );
}
```

### Texts for your users

The original text of an issue is for developers, such as `must satisfy the rule min=3`. With the option `message`, you choose the text. It gets the `path` and the original `message`. If it returns `undefined`, the original text stays.

<!-- source: shared/app/products/messages.ts -->
```ts
const messages: Record<string, string | undefined> = {
  "body.name": "Use 3 to 60 characters",
  "body.code": "Start the code with P-",
  "body.price": "Enter a whole number, at least 1",
  "body.stock": "Enter a whole number, or nothing",
  "body.tags": "Use at most 3 tags",
  "body.tags.*": "Use at least 2 characters",
  // The rule across fields. Its path is "" in Go, and "body" in TypeScript.
  "": "Enter a stock, or keep the product as a draft",
  body: "Enter a stock, or keep the product as a draft",
};

/** The text for an issue. `undefined` keeps the original one. */
export function messageOf({ path }: { path: string }) {
  return messages[path.replace(/\.\d+(?=\.|$)/g, ".*")];
}

/** Whether the forms show a problem with this value next to an input. They show the others at the end. */
export function hasInput(path: string) {
  return /^body\.(name|code|price|stock|tags)(\.|$)/.test(path);
}
```

`path` is a text with dots, also for an item of a list: `body.tags.0`. An issue from the server has the same form, so one function is enough for both.

### Create data

This form also has a list, an optional number, a rule across fields, and an error of its own, `NAME_TAKEN`. The rules in Go:

<!-- source: go/app/api/products/route.go#create -->
```go
type Status string

const (
	StatusDraft     Status = "draft"
	StatusPublished Status = "published"
)

type CreateReq struct {
	Body struct {
		Name   string   `json:"name" validate:"min=3,max=60"`
		Code   string   `json:"code" validate:"startswith=P-"` // only the server knows this rule
		Price  int      `json:"price" validate:"min=1"`
		Stock  *int     `json:"stock" validate:"omitempty,min=0"`
		Status Status   `json:"status" validate:"oneof=draft published"`
		Tags   []string `json:"tags" validate:"max=3,dive,min=2"`
	}
}

func (req CreateReq) Validate() error {
	if req.Body.Status == StatusPublished && req.Body.Stock == nil {
		return errors.New("a published product needs a stock")
	}
	return nil
}
```

And in TypeScript:

<!-- source: ts/app/api/products/schema.ts#create -->
```ts
export const createBody = z
  .object({
    name: z.string().min(3).max(60),
    code: z.string().startsWith("P-"),
    price: z.number().int().min(1),
    stock: z.number().int().min(0).nullish(),
    status: z.enum(["draft", "published"]),
    tags: z.array(z.string().min(2)).max(3),
  })
  .refine((body) => body.status === "draft" || body.stock != null, "a published product needs a stock");
```

<!-- source: shared/app/products/new/create-product.tsx -->
```tsx
"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import type { InferInput } from "next-go-bridge/client";
import { useState } from "react";
import { type FieldPath, useForm, useWatch } from "react-hook-form";
import { api } from "@/lib/api.client";
import { Field } from "../field";
import { hasInput, messageOf } from "../messages";

type Input = InferInput<typeof api.products.create>;

const resolver = standardSchemaResolver(api.products.create.schema({ message: messageOf }));

export function CreateProduct() {
  const [id, setId] = useState<string>();
  const { register, handleSubmit, setError, setValue, control, formState } = useForm({
    resolver,
    mode: "onChange",
    defaultValues: { body: { name: "", code: "", status: "draft", tags: [] } },
  });
  const { errors, isSubmitting } = formState;
  const tags = useWatch({ control, name: "body.tags" });

  const create = handleSubmit(async (input) => {
    setId(undefined);
    const result = await api.products.create.safe(input);
    if (result.ok) return setId(result.data.id);
    switch (result.error.code) {
      case "VALIDATION_ERROR":
        for (const issue of result.error.data.issues) {
          const name = hasInput(issue.path) ? (issue.path as FieldPath<Input>) : "root";
          setError(name, { message: messageOf(issue) ?? issue.message });
        }
        break;
      case "NAME_TAKEN":
        setError("body.name", { message: "This name is taken" });
        break;
      default:
        setError("root", { message: "The product was not saved" });
    }
  });

  return (
    <form onSubmit={create} noValidate>
      <Field label="Name" problem={errors.body?.name?.message} {...register("body.name")} />
      <Field label="Code" problem={errors.body?.code?.message} {...register("body.code")} />
      <Field
        label="Price"
        type="number"
        problem={errors.body?.price?.message}
        {...register("body.price", { valueAsNumber: true })}
      />
      <Field
        label="Stock"
        type="number"
        problem={errors.body?.stock?.message}
        {...register("body.stock", { setValueAs: (value) => (value === "" || value == null ? undefined : Number(value)) })}
      />
      <select aria-label="Status" {...register("body.status")}>
        <option value="draft">Draft</option>
        <option value="published">Published</option>
      </select>
      {tags.map((_, i) => (
        <Field key={i} label={`Tag ${i + 1}`} problem={errors.body?.tags?.[i]?.message} {...register(`body.tags.${i}`)} />
      ))}
      <button type="button" onClick={() => setValue("body.tags", [...tags, ""])}>
        Add a tag
      </button>
      <p>{errors.body?.tags?.root?.message ?? errors.body?.tags?.message}</p>
      <button disabled={isSubmitting}>Create</button>
      <p role="alert">{errors.root?.message ?? errors.body?.message}</p>
      {id && <p>Created {id}</p>}
    </form>
  );
}
```

- **Rules across fields.** The browser does not run `Validate` of Go, so that problem comes from the server, with an empty `path`. The `refine` in TypeScript runs in the browser, and its `path` is `body`. The form shows both. To show the problem at a field, pass a `path` to `refine`.
- **Lists.** `useFieldArray` only accepts lists of objects. For a list of texts, use `setValue`, as here. If the items have inputs, the resolver puts a problem with the list as a whole in `errors.body.tags.root`.

### Numbers

An empty number input has the value `NaN` with `valueAsNumber`:

| Field | What happens |
|---|---|
| Required, in a body | `NaN` becomes `null` in JSON, so the form shows a problem |
| `*int` in Go, or `nullish()` in Zod, in a body | `null` means that there is no value, so it is accepted |
| In a query or an upload | It cannot be sent, so the form shows a problem, also if the field is optional |

To leave out an optional number, turn an empty input into `undefined`, as `setValueAs` does for `stock` above.

A plain call throws a `TypeError` for `NaN` in a query. The schema reports it as an issue instead, because a form often has such values until it is complete.

### Upload a file

`register` gives you a `FileList` for an `<input type="file">`, and the route expects a `File`. Use a `Controller`. This form calls the route from [Uploads and downloads](files.md#receive-files):

<!-- source: shared/app/documents/new/upload-document.tsx -->
```tsx
"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import type { InferInput } from "next-go-bridge/client";
import { useState } from "react";
import { Controller, type FieldPath, useForm } from "react-hook-form";
import { api } from "@/lib/api.client";

type Input = InferInput<typeof api.documents.upload>;

const messages: Record<string, string | undefined> = { title: "Enter a title", file: "Choose a file" };
const messageOf = ({ path }: { path: string }) => messages[path];
const resolver = standardSchemaResolver(api.documents.upload.schema({ message: messageOf }));

export function UploadDocument() {
  const [size, setSize] = useState<number>();
  const { control, register, handleSubmit, setError, formState } = useForm({ resolver, defaultValues: { title: "" } });
  const { errors, isSubmitting } = formState;

  const upload = handleSubmit(async (input) => {
    setSize(undefined);
    const result = await api.documents.upload.safe(input);
    if (result.ok) return setSize(result.data.size);
    if (result.error.code !== "VALIDATION_ERROR") return setError("root", { message: "The file was not uploaded" });
    for (const issue of result.error.data.issues) {
      const name = (issue.path || "root") as FieldPath<Input>;
      setError(name, { message: messageOf(issue) ?? issue.message });
    }
  });

  return (
    <form onSubmit={upload} noValidate>
      <input aria-label="Title" {...register("title")} />
      <p>{errors.title?.message}</p>
      <Controller
        control={control}
        name="file"
        render={({ field: { ref, name, onBlur, onChange }, fieldState }) => (
          <>
            <input
              type="file"
              aria-label="File"
              {...{ ref, name, onBlur }}
              onChange={(event) => onChange(event.target.files?.[0])}
            />
            <p>{fieldState.error?.message}</p>
          </>
        )}
      />
      <button disabled={isSubmitting}>Upload</button>
      <p role="status">{errors.root?.message ?? (size !== undefined && `Uploaded ${size} bytes`)}</p>
    </form>
  );
}
```

## TanStack Form

```bash
npm install @tanstack/react-form
```

The same form for a new product, with the same route, texts, and `Field`:

<!-- source: shared/app/products/tanstack/create-product.tsx -->
```tsx
"use client";

import { useForm } from "@tanstack/react-form";
import type { InferInput } from "next-go-bridge/client";
import { useState } from "react";
import { api } from "@/lib/api.client";
import { Field } from "../field";
import { hasInput, messageOf } from "../messages";

type Input = InferInput<typeof api.products.create>;

const defaultValues = {
  body: { name: "", code: "", price: NaN, stock: null, status: "draft", tags: [] },
} as Input;

export function CreateProduct() {
  const [id, setId] = useState<string>();
  // The problems that the server has found, by the path of their issue. "" is for those without an input.
  const [problems, setProblems] = useState<Record<string, string>>({});
  const form = useForm({
    defaultValues,
    validators: { onChange: api.products.create.schema({ message: messageOf }) },
    listeners: { onChange: () => setProblems({}) },
    // Runs if the schema has found nothing.
    onSubmit: async ({ value }) => {
      setId(undefined);
      setProblems({});
      const result = await api.products.create.safe(value);
      if (result.ok) return setId(result.data.id);
      switch (result.error.code) {
        case "VALIDATION_ERROR":
          return setProblems(
            Object.fromEntries(
              result.error.data.issues.map((issue) => [hasInput(issue.path) ? issue.path : "", messageOf(issue) ?? issue.message]),
            ),
          );
        case "NAME_TAKEN":
          return setProblems({ "body.name": "This name is taken" });
        default:
          return setProblems({ "": "The product was not saved" });
      }
    },
  });

  /** The schema reports the problems of all fields. Show them only where someone has typed, or after a submit. */
  function problemOf(path: string, { isTouched, errors }: { isTouched: boolean; errors: ({ message: string } | undefined)[] }) {
    return (isTouched ? errors[0]?.message : undefined) ?? problems[path];
  }

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <form.Field name="body.name">
        {({ state: { value, meta }, handleChange }) => (
          <Field
            label="Name"
            problem={problemOf("body.name", meta)}
            value={value}
            onChange={(event) => handleChange(event.target.value)}
          />
        )}
      </form.Field>
      <form.Field name="body.code">
        {({ state: { value, meta }, handleChange }) => (
          <Field
            label="Code"
            problem={problemOf("body.code", meta)}
            value={value}
            onChange={(event) => handleChange(event.target.value)}
          />
        )}
      </form.Field>
      <form.Field name="body.price">
        {({ state: { value, meta }, handleChange }) => (
          <Field
            label="Price"
            type="number"
            problem={problemOf("body.price", meta)}
            value={Number.isNaN(value) ? "" : value}
            onChange={(event) => handleChange(event.target.valueAsNumber)}
          />
        )}
      </form.Field>
      <form.Field name="body.stock">
        {({ state: { value, meta }, handleChange }) => (
          <Field
            label="Stock"
            type="number"
            problem={problemOf("body.stock", meta)}
            value={value ?? ""}
            onChange={(event) => handleChange(event.target.value === "" ? null : event.target.valueAsNumber)}
          />
        )}
      </form.Field>
      <form.Field name="body.status">
        {({ state: { value }, handleChange }) => (
          <select
            aria-label="Status"
            value={value}
            onChange={(event) => handleChange(event.target.value as typeof value)}
          >
            <option value="draft">Draft</option>
            <option value="published">Published</option>
          </select>
        )}
      </form.Field>
      <form.Field name="body.tags">
        {(tags) => (
          <>
            {tags.state.value.map((_, i) => (
              <form.Field key={i} name={`body.tags[${i}]`}>
                {({ state: { value, meta }, handleChange }) => (
                  <Field
                    label={`Tag ${i + 1}`}
                    problem={problemOf(`body.tags.${i}`, meta)}
                    value={value}
                    onChange={(event) => handleChange(event.target.value)}
                  />
                )}
              </form.Field>
            ))}
            <button type="button" onClick={() => tags.pushValue("")}>
              Add a tag
            </button>
            <p>{problemOf("body.tags", tags.state.meta)}</p>
          </>
        )}
      </form.Field>
      <form.Subscribe selector={({ errorMap, isSubmitting }) => ({ errorMap, isSubmitting })}>
        {({ errorMap: { onChange }, isSubmitting }) => (
          <>
            <button disabled={isSubmitting}>Create</button>
            {/* Problems without a field. The path of a rule across fields is "" or "body". */}
            <p role="alert">{(onChange?.[""] ?? onChange?.body)?.[0]?.message ?? problems[""]}</p>
          </>
        )}
      </form.Subscribe>
      {id && <p>Created {id}</p>}
    </form>
  );
}
```

- `defaultValues` needs `as InferInput<typeof call>`. Without it, TypeScript reads `"draft"` as any `string`.
- `onChange` checks all fields after each change, and also on submit. `isTouched` hides the problems of fields that nobody has used yet.
- Keep the problems from the server in a `useState`, as here. If a validator such as `onSubmitAsync` returns a problem for a field, TanStack Form keeps it until that field changes, and does not send the form again before.
- The name of a list item is `body.tags[0]`, but the path of its issue is `body.tags.0`. TanStack Form changes the paths of the schema by itself.
- If a schema in TypeScript is asynchronous, for example because of an `async` function in `refine`, use `onChangeAsync` instead of `onChange`. A synchronous validator of TanStack Form throws an error for it. An older check that takes longer can then replace the result of a newer one, so prefer a synchronous schema. Rules from Go are always synchronous.

## Without a library

`safe` already [checks the input](validation.md#in-the-browser) before it sends a request. With `validate`, a small form also shows problems while someone types:

<!-- source: shared/app/products/rename/rename-product.tsx -->
```tsx
"use client";

import type { InferOutput } from "next-go-bridge/client";
import { type FormEvent, useRef, useState } from "react";
import { api } from "@/lib/api.client";
import { Field } from "../field";
import { messageOf } from "../messages";

type Product = InferOutput<typeof api.products.getById>;

export function RenameProduct({ product }: { product: Product }) {
  const [name, setName] = useState(product.name);
  const [problem, setProblem] = useState<string>();
  const [status, setStatus] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const latest = useRef(name);
  const inputWith = (name: string) => ({ id: product.id, body: { name, price: product.price } });

  async function change(name: string) {
    latest.current = name;
    setName(name);
    setStatus("");
    const result = await api.products.update.validate(inputWith(name));
    if (latest.current !== name) return; // someone has typed on
    const issue = result.ok ? undefined : result.error.data.issues.find(({ path }) => path === "body.name");
    setProblem(issue && (messageOf(issue) ?? issue.message));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setIsSaving(true);
    setStatus("");
    setProblem(undefined);
    const result = await api.products.update.safe(inputWith(name)); // checks the input first
    setIsSaving(false);
    if (result.ok) return setStatus("Saved");
    if (result.error.code !== "VALIDATION_ERROR") return setStatus("The product was not saved");
    for (const issue of result.error.data.issues) {
      const text = messageOf(issue) ?? issue.message;
      if (issue.path === "body.name") setProblem(text);
      else setStatus(text);
    }
  }

  return (
    <form onSubmit={save}>
      <Field
        label="Name"
        problem={problem}
        value={name}
        readOnly={isSaving}
        onChange={(event) => change(event.target.value)}
      />
      <button disabled={isSaving}>Save</button>
      <p role="status">{status}</p>
    </form>
  );
}
```

`validate` returns a promise, so `change` ignores the result for an older text. It stops at the same point as the server: in Go, the rules do not run while a field is missing or has the wrong type. `schema()` reports these problems together with the broken rules.

## Good to know

- **The server decides.** `schema()` has the same [limits](validation.md#rules-from-go) as `validate`, so a form that passes can still fail with a `VALIDATION_ERROR`. Always handle it, as in the examples.
- **Values do not change.** The library gets back the same object. If a schema in TypeScript changes a value, for example with `transform` or `trim`, only the handler sees the new one.
- **Fields that are only in the form,** such as a checkbox to accept the terms, are a type error in both libraries, because the route does not know them. Keep them in a `useState`.
- **Maps.** If the key of a map contains a dot, its problem does not appear at the right field, because `path` is one text with dots.
- **Results.** There is a schema for the input of a call, but not for its result.
