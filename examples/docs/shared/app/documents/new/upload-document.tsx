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
