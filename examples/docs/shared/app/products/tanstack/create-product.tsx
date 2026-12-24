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
