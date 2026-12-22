"use client";

import { useState } from "react";
import { type Outcome, type Runtime, runtimes } from "@/lib/calls";
import { Outcomes } from "@/lib/outcomes";
import { loginAndRead, readProbeCookie, runInAction, setProbeCookie } from "./actions";

export default function ActionsPage() {
  const [results, setResults] = useState<Partial<Record<Runtime, Outcome[]>>>({});
  const [value, setValue] = useState("alice");
  const [log, setLog] = useState<string[]>([]);
  const add = (line: string) => setLog((lines) => [...lines, line]);

  return (
    <main>
      <h1>Server Action</h1>
      {runtimes.map((runtime) => (
        <button
          key={runtime}
          onClick={async () => {
            const outcomes = await runInAction(runtime);
            setResults((previous) => ({ ...previous, [runtime]: outcomes }));
          }}
        >
          Call {runtime}
        </button>
      ))}
      {runtimes.map((runtime) => {
        const outcomes = results[runtime];
        return outcomes && <Outcomes key={runtime} runtime={runtime} outcomes={outcomes} />;
      })}

      <h2>Cookies</h2>
      <label>
        Value <input value={value} onChange={(event) => setValue(event.target.value)} />
      </label>
      {runtimes.map((runtime) => (
        <span key={runtime}>
          <button onClick={async () => add(`login ${runtime}: ${await loginAndRead(runtime, value)}`)}>
            Log in with {runtime}
          </button>
          <button
            onClick={async () => {
              await setProbeCookie(runtime, value);
              add(`set ${runtime}`);
            }}
          >
            Set cookie with {runtime}
          </button>
        </span>
      ))}
      <button onClick={async () => add(`read ${JSON.stringify(await readProbeCookie())}`)}>Read cookie</button>
      <ol data-testid="log">
        {log.map((line, index) => (
          <li key={index}>{line}</li>
        ))}
      </ol>
    </main>
  );
}
