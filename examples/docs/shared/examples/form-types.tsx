import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useForm as useTanStackForm } from "@tanstack/react-form";
import type { InferInput } from "next-go-bridge/client";
import { useFieldArray, useForm } from "react-hook-form";
import { api } from "@/lib/api.client";

// Nothing imports this file. `next build` checks its types, so it proves what docs/guide/forms.md says about them.

type Input = InferInput<typeof api.products.update>;
const product: Input = { id: "1", body: { name: "Lamp", price: 20 } };

export function ReactHookForm() {
  const { register, handleSubmit } = useForm({
    resolver: standardSchemaResolver(api.products.update.schema()),
    defaultValues: product,
  });
  register("body.name");
  // @ts-expect-error There is no such field.
  register("body.nam");
  // @ts-expect-error A field that is not part of the input
  register("accepted");
  return handleSubmit((input) => {
    const same: Input = input;
    // @ts-expect-error The input is not `any`.
    const other: { other: string } = input;
    return [same, other];
  });
}

export function ListOfTexts() {
  const { control } = useForm({ resolver: standardSchemaResolver(api.products.create.schema()) });
  // @ts-expect-error `useFieldArray` only accepts lists of objects.
  return useFieldArray({ control, name: "body.tags" });
}

export function TanStackForm() {
  const form = useTanStackForm({
    defaultValues: product,
    validators: { onChange: api.products.update.schema() },
    onSubmit: ({ value }) => api.products.update(value),
  });
  // @ts-expect-error There is no such field.
  return <form.Field name="body.nam">{() => null}</form.Field>;
}

export function WithoutTheType() {
  return useTanStackForm({
    defaultValues: { body: { title: "", status: "draft", tags: [] } },
    // @ts-expect-error `status` is a string here, so `defaultValues` needs `as InferInput<...>`.
    validators: { onChange: api.posts.create.schema() },
  });
}

export function WithAnotherField() {
  return useTanStackForm({
    defaultValues: { ...product, accepted: false },
    // @ts-expect-error A field that is not part of the input
    validators: { onChange: api.products.update.schema() },
  });
}
