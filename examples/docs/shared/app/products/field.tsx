import { type ComponentProps, useId } from "react";

type FieldProps = ComponentProps<"input"> & { label: string; problem: string | undefined };

/** An input with its label and its problem. */
export function Field({ label, problem, ...input }: FieldProps) {
  const id = useId();
  return (
    <div>
      <label>
        {label} <input {...input} aria-invalid={problem !== undefined} aria-describedby={id} />
      </label>
      <span id={id}>{problem}</span>
    </div>
  );
}
