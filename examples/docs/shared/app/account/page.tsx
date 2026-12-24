import { redirect } from "next/navigation";
import { Suspense } from "react";
import { api } from "@/lib/api.server";
import { Account } from "./account";

async function User() {
  const result = await api.account.current.safe();
  if (!result.ok) {
    if (result.error.code === "UNAUTHORIZED") redirect("/account/login");
    throw result.error;
  }
  return <h1>{result.data.user}</h1>;
}

export default function Page() {
  return (
    <main>
      <Suspense>
        <User />
      </Suspense>
      <Account />
    </main>
  );
}
