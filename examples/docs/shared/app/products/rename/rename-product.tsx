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
