"use client";

import { useState } from "react";
import { api } from "@/lib/api.client";
import { type Outcome, type Runtime, runCalls, runtimes } from "@/lib/calls";
import { Outcomes } from "@/lib/outcomes";

export default function ClientPage() {
  const [results, setResults] = useState<Partial<Record<Runtime, Outcome[]>>>({});

  async function run(runtime: Runtime) {
    let outcomes: Outcome[];
    try {
      outcomes = await runCalls(api[runtime]);
    } catch (error) {
      outcomes = [{ call: "failed", result: String(error) }];
    }
    setResults((previous) => ({ ...previous, [runtime]: outcomes }));
  }

  return (
    <main>
      <h1>Client Component</h1>
      {runtimes.map((runtime) => (
        <button key={runtime} onClick={() => run(runtime)}>Call {runtime}</button>
      ))}
      {runtimes.map((runtime) => {
        const outcomes = results[runtime];
        return outcomes && <Outcomes key={runtime} runtime={runtime} outcomes={outcomes} />;
      })}
    </main>
  );
}
