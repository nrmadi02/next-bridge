import { Suspense } from "react";
import { api } from "@/lib/api.server";

async function Users() {
  const [go, ts] = await Promise.all([api.go.session.current.safe(), api.ts.session.current.safe()]);
  return <p>{`Go knows ${go.ok ? go.data.name : go.error.code}, TypeScript knows ${ts.ok ? ts.data.name : ts.error.code}`}</p>;
}

export default function Page() {
  return (
    <Suspense>
      <Users />
    </Suspense>
  );
}
