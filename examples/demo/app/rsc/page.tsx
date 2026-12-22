import { Suspense } from "react";
import { api } from "@/lib/api.server";
import { runCalls } from "@/lib/calls";
import { Outcomes } from "@/lib/outcomes";

export default function ServerPage() {
  return (
    <main>
      <h1>Server Component</h1>
      {/* Only needed with cacheComponents: the calls forward the cookies, so they run for each request. */}
      <Suspense>
        <Calls />
      </Suspense>
    </main>
  );
}

async function Calls() {
  const [go, ts, goUser, tsUser] = await Promise.all([
    runCalls(api.go),
    runCalls(api.ts),
    // The cookies of the visitor are forwarded.
    api.go.session.current.safe(),
    api.ts.session.current.safe(),
  ]);
  return (
    <>
      <p>
        Session: Go says <b data-testid="go-user">{goUser.ok ? goUser.data.user : goUser.error.code}</b>, TypeScript
        says <b data-testid="ts-user">{tsUser.ok ? tsUser.data.user : tsUser.error.code}</b>.
      </p>
      <Outcomes runtime="go" outcomes={go} />
      <Outcomes runtime="ts" outcomes={ts} />
    </>
  );
}
