import { redirect } from "next/navigation";
import { Suspense } from "react";
import { api } from "@/lib/api.server";

async function Notes() {
  const result = await api.notes.list.safe();
  if (!result.ok) {
    if (result.error.code === "UNAUTHORIZED") redirect("/login");
    throw result.error;
  }
  return <ul>{result.data.items.map((note) => <li key={note.id}>{note.text}</li>)}</ul>;
}

export default function Page() {
  return (
    <Suspense>
      <Notes />
    </Suspense>
  );
}
