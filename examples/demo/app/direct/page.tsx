import { Suspense } from "react";
import { api } from "@/lib/api.direct";
import { runCalls } from "@/lib/calls";
import { Outcomes } from "@/lib/outcomes";
import { Login } from "./login";

export default function DirectPage() {
  return (
    <main>
      <h1>Direct call</h1>
      <Login />
      <Suspense>
        <Calls />
      </Suspense>
    </main>
  );
}

/** Calls the handlers in route.ts without HTTP. */
async function Calls() {
  const current = await api.ts.session.current.safe();
  return (
    <>
      <p>
        The page says: <b data-testid="page-user">{current.ok ? current.data.user : current.error.code}</b>
      </p>
      <Outcomes runtime="ts" outcomes={await runCalls(api.ts)} />
    </>
  );
}
