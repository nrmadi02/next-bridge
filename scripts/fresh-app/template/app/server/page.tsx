import { Suspense } from "react";
import { api } from "@/lib/api.server";

async function People() {
  const [go, ts] = await Promise.all([api.go.people.getById("a b"), api.ts.people.getById("a b")]);
  return <p>{`${go.name} got ${go.id}, ${ts.name} got ${ts.id}`}</p>;
}

export default function Page() {
  return (
    <Suspense>
      <People />
    </Suspense>
  );
}
