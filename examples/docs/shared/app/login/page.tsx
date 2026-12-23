import { Suspense } from "react";
import { api } from "@/lib/api.server";
import { login } from "./actions";

async function User() {
  const session = await api.session.current.safe();
  return <p>{session.ok ? session.data.user : session.error.code}</p>;
}

export default function Page() {
  return (
    <form action={login}>
      <input name="user" aria-label="Name" />
      <input name="password" aria-label="Password" type="password" />
      <button>Log in</button>
      <Suspense>
        <User />
      </Suspense>
    </form>
  );
}
