"use client";

import { api } from "@/lib/api.fetch";

export default function Page() {
  return (
    <main>
      <meta name="csrf-token" content="example" />
      <button onClick={() => api.notes.create.safe({ body: { text: "Hello" } })}>Save</button>
    </main>
  );
}
