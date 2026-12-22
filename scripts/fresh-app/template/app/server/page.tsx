import { Suspense } from "react";
import { api } from "@/lib/api.server";

async function People() {
  const [go, ts] = await Promise.all([api.go.people.getById("a b"), api.ts.people.getById("a b")]);
  let sum = 0;
  for (const { count } of [api.go.count, api.ts.count]) {
    for await (const { value } of count.stream({ to: 3 })) sum += value;
  }
  return <p>{`${go.name} got ${go.id}, ${ts.name} got ${ts.id}, the streams got ${sum}`}</p>;
}

export default function Page() {
  return (
    <Suspense>
      <People />
    </Suspense>
  );
}
