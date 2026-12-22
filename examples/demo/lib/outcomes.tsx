import type { Outcome, Runtime } from "./calls";

export function Outcomes({ runtime, outcomes }: { runtime: Runtime; outcomes: Outcome[] }) {
  return (
    <section>
      <h2>{runtime}</h2>
      <pre data-testid={runtime} style={{ whiteSpace: "pre-wrap" }}>
        {`[\n${outcomes.map((outcome) => `  ${JSON.stringify(outcome)}`).join(",\n")}\n]`}
      </pre>
    </section>
  );
}
