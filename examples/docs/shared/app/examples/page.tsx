"use client";

import { useState } from "react";
import * as calls from "@/examples/calls";
import * as errors from "@/examples/errors";
import * as files from "@/examples/files";
import * as keys from "@/examples/keys";
import * as quick from "@/examples/quick";
import * as streams from "@/examples/streams";
import * as validation from "@/examples/validation";

const examples: Record<string, () => unknown> = {
  typedCall: quick.typedCall,
  ...calls,
  "errors.safe": () => Promise.all([errors.safe("42", "Hello"), errors.safe("1", "Hello"), errors.safe("42", "x")]),
  "errors.caught": () => errors.caught("1"),
  "errors.anyCode": () => Promise.all([errors.anyCode("42", "Hello"), errors.anyCode("1", "Hello"), errors.anyCode("42", "x")]),
  "errors.otherOperation": errors.otherOperation,
  "errors.dates": () => errors.dates("2026-12-22", "2026-12-21"),
  "errors.withoutData": errors.withoutData,
  "files.roundTrip": files.roundTrip,
  "files.missing": files.missing,
  "files.tooLarge": files.tooLarge,
  "keys.keys": keys.keys,
  "keys.cached": keys.cached,
  "keys.attempts": keys.attempts,
  "streams.read": streams.read,
  "streams.leave": streams.leave,
  "streams.before": () => streams.errors("secret"),
  "streams.after": () => streams.errors("this is secret"),
  "streams.invalid": () => streams.errors("").catch((error) => error.code),
  "streams.again": streams.again,
  "validation.check": () => Promise.all([validation.check("Hello"), validation.check("Hi")]),
  "validation.emptyNumbers": validation.emptyNumbers,
  "validation.issuesOfEvent": validation.issuesOfEvent,
};

/** Runs every example, and shows the results for tests/examples.spec.ts. */
export default function Page() {
  const [results, setResults] = useState("");
  async function run() {
    const entries = Object.entries(examples).map(async ([name, example]) => {
      try {
        return [name, await example()];
      } catch (error) {
        return [name, `Failed: ${error}`];
      }
    });
    setResults(JSON.stringify(Object.fromEntries(await Promise.all(entries))));
  }
  return (
    <main>
      <button onClick={run}>Run</button>
      <pre data-testid="results">{results}</pre>
    </main>
  );
}
