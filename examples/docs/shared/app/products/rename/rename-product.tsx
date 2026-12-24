"use client";

import type { InferOutput } from "next-go-bridge/client";
import { type FormEvent, useState } from "react";
import { api } from "@/lib/api.client";
import { Field } from "../field";
import { messageOf } from "../messages";

type Product = InferOutput<typeof api.products.getById>;

export function RenameProduct({ product }: { product: Product }) {
  const [name, setName] = useState(product.name);
  const [problem, setProblem] = useState<string>();
  const [status, setStatus] = useState("");
  const inputWith = (name: string) => ({ id: product.id, body: { name, price: product.price } });

  async function change(name: string) {
    setName(name);
    const result = await api.products.update.validate(inputWith(name));
    setProblem(result.ok ? undefined : result.error.data.issues.map(messageOf)[0]);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const result = await api.products.update.safe(inputWith(name)); // checks the input first
    if (result.ok) setStatus("Saved");
    else if (result.error.code === "VALIDATION_ERROR") setProblem(result.error.data.issues.map(messageOf)[0]);
    else setStatus("The product was not saved");
  }

  return (
    <form onSubmit={save}>
      <Field label="Name" problem={problem} value={name} onChange={(event) => change(event.target.value)} />
      <button>Save</button>
      <p role="status">{status}</p>
    </form>
  );
}
