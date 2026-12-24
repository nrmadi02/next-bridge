"use client";

import { useForm } from "@tanstack/react-form";
import type { InferInput } from "next-go-bridge/client";
import { useState } from "react";
import { api } from "@/lib/api.client";
import { Field } from "../field";
import { messageOf } from "../messages";

type Input = InferInput<typeof api.products.create>;
type Problems = { form?: string; fields: Record<string, { message: string }> };

const defaultValues = {
  body: { name: "", code: "", price: NaN, stock: null, status: "draft", tags: [] },
} as Input;

export function CreateProduct() {
  const [id, setId] = useState<string>();
  const form = useForm({
    defaultValues,
    validators: {
      onChange: api.products.create.schema({ message: messageOf }),
      // Runs on submit, if the schema has found nothing. The form shows what it returns.
      onSubmitAsync: async ({ value }): Promise<Problems | undefined> => {
        const result = await api.products.create.safe(value);
        if (result.ok) {
          setId(result.data.id);
          return undefined;
        }
        switch (result.error.code) {
          case "VALIDATION_ERROR":
            return problemsOf(result.error.data.issues);
          case "NAME_TAKEN":
            return { fields: { "body.name": { message: "This name is taken" } } };
          default:
            return { form: "The product was not saved", fields: {} };
        }
      },
    },
  });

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
            problem={problemOf(meta)}
            value={value}
            onChange={(event) => handleChange(event.target.value)}
          />
        )}
      </form.Field>
      <form.Field name="body.code">
        {({ state: { value, meta }, handleChange }) => (
          <Field
            label="Code"
            problem={problemOf(meta)}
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
            problem={problemOf(meta)}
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
            problem={problemOf(meta)}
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
                    problem={problemOf(meta)}
                    value={value}
                    onChange={(event) => handleChange(event.target.value)}
                  />
                )}
              </form.Field>
            ))}
            <button type="button" onClick={() => tags.pushValue("")}>
              Add a tag
            </button>
            <p>{tags.state.meta.errors[0]?.message}</p>
          </>
        )}
      </form.Field>
      <form.Subscribe selector={({ errorMap, isSubmitting }) => ({ errorMap, isSubmitting })}>
        {({ errorMap: { onChange, onSubmit }, isSubmitting }) => (
          <>
            <button disabled={isSubmitting}>Create</button>
            {/* Problems without a field. The path of a rule across fields is "" or "body". */}
            <p role="alert">{(onChange?.[""] ?? onChange?.body)?.[0]?.message ?? onSubmit}</p>
          </>
        )}
      </form.Subscribe>
      {id && <p>Created {id}</p>}
    </form>
  );
}

/** The schema reports the problems of all fields. Show them only where someone has typed, or after a submit. */
function problemOf({ isTouched, errors }: { isTouched: boolean; errors: ({ message: string } | undefined)[] }) {
  return isTouched ? errors[0]?.message : undefined;
}

/** The fields of the form have names such as `body.tags[0]`, and the path of an issue is `body.tags.0`. */
function problemsOf(issues: { path: string; message: string }[]): Problems {
  const problems: Problems = { fields: {} };
  for (const issue of issues) {
    const message = messageOf(issue) ?? issue.message;
    if (issue.path.startsWith("body.")) problems.fields[issue.path.replace(/\.(\d+)/g, "[$1]")] = { message };
    else problems.form = message;
  }
  return problems;
}
