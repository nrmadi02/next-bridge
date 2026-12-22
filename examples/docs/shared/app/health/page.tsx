import { connection } from "next/server";
import { Suspense } from "react";
import { api } from "@/lib/api.server";

async function Health() {
  await connection(); // wait for a request, because the server does not run during `next build`
  const health = await api.health.ping(undefined, { forward: false, next: { revalidate: 60 } });
  return <p>Checked at {health.checkedAt}</p>;
}

export default function Page() {
  return (
    <Suspense>
      <Health />
    </Suspense>
  );
}
