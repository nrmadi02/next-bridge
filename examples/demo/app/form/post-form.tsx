"use client";

import type { ValidationIssue } from "next-go-bridge/client";
import { type FormEvent, useId, useRef, useState } from "react";
import { api } from "@/lib/api.client";
import type { Runtime } from "@/lib/calls";

const empty = { title: "", status: "", tags: "", note: "" };
type Values = typeof empty;
type Name = keyof Values;

const toBody = ({ title, status, tags, note }: Values) => ({
  title,
  status: status as "draft" | "published", // or "", which the validation reports
  tags: tags === "" ? [] : tags.split(",").map((tag) => tag.trim()),
  note: note || null,
});

/** Creates a post. The errors look the same whether the browser or the server has found them. */
export function PostForm({ runtime }: { runtime: Runtime }) {
  const { create } = api[runtime].posts;
  const [values, setValues] = useState(empty);
  const [changed, setChanged] = useState<Name[]>([]);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [status, setStatus] = useState("ready");
  const id = useId();
  /** Counts the checks and calls, because a slow one can end after the next one has started. */
  const latest = useRef(0);

  async function change(name: Name, value: string) {
    const next = { ...values, [name]: value };
    setValues(next);
    setChanged((names) => [...names, name]);
    setStatus("editing");
    const current = ++latest.current;
    const result = await create.validate({ body: toBody(next) });
    if (current === latest.current) setIssues(result.ok ? [] : result.error.data.issues);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setChanged(Object.keys(empty) as Name[]);
    setStatus("sending");
    const current = ++latest.current;
    const result = await create.safe({ body: toBody(values) });
    if (current !== latest.current) return;
    if (result.ok) {
      setIssues([]);
      setStatus(`created: ${result.data.title}`);
    } else {
      const { error } = result;
      setIssues(error.code === "VALIDATION_ERROR" ? error.data.issues : []);
      setStatus(error.code);
    }
  }

  /** The props of one control. Its errors are shown once it was changed, or after a submit. */
  function field(name: Name) {
    const invalid = changed.includes(name) && issuesOf(name).length > 0;
    return {
      id: `${id}-${name}`,
      value: values[name],
      onChange: (event: { target: { value: string } }) => change(name, event.target.value),
      "aria-invalid": invalid,
      "aria-describedby": `${id}-${name}-errors`,
    };
  }
  /** Also the ones of the elements, such as "body.tags.1". */
  const issuesOf = (name: Name) => issues.filter(({ path }) => `${path}.`.startsWith(`body.${name}.`));
  const errors = (name: Name) => (
    <ul id={`${id}-${name}-errors`} data-testid={`${name}-errors`}>
      {changed.includes(name) && issuesOf(name).map(({ path, message }, index) => <li key={index}>{`${path}: ${message}`}</li>)}
    </ul>
  );

  return (
    <section data-testid={runtime}>
      <h2>{runtime}</h2>
      <form onSubmit={submit} noValidate>
        <label htmlFor={`${id}-title`}>Title</label>{" "}
        <input {...field("title")} />
        {errors("title")}
        <label htmlFor={`${id}-status`}>Status</label>{" "}
        <select {...field("status")}>
          <option value="">Choose one</option>
          <option value="draft">Draft</option>
          <option value="published">Published</option>
        </select>
        {errors("status")}
        <label htmlFor={`${id}-tags`}>Tags, separated by commas</label>{" "}
        <input {...field("tags")} />
        {errors("tags")}
        <label htmlFor={`${id}-note`}>Note</label>{" "}
        <textarea {...field("note")} />
        {errors("note")}
        <button>Create</button>
      </form>
      <p data-testid="status">{status}</p>
    </section>
  );
}
