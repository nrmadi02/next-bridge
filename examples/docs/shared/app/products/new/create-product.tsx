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
