import { Suspense } from "react";
import { api } from "@/lib/api.server";

async function Account() {
  const account = await api.account.current.safe();
  return <p>{account.ok ? account.data.user : account.error.code}</p>;
}

export default function Page() {
  return (
    <Suspense>
      <Account />
    </Suspense>
  );
}
