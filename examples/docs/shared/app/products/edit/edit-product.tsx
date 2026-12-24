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
