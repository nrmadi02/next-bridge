import "server-only";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { notFound } from "next/navigation";
import { BridgeError } from "next-go-bridge/client/server";
import { api as direct } from "@/lib/api.direct";
import { api as http } from "@/lib/api.server";
import { exchangeFiles, type Runtime, runCalls } from "@/lib/calls";
import { observe } from "./observe";

// Runs any call that a file describes, for tests/contract/transport.test.ts. Never do this in a real app.

export type Job = { runtime: Runtime; transport: "http" | "direct" } & (
  | { all: "calls" | "files" }
  | {
      all?: undefined;
      /** Such as "posts.list". */
      operation: string;
      kind: "json" | "stream" | "file";
      input: Record<string, unknown>;
      headers: Record<string, string>;
      /** Replaces the body that the client makes. `file` is the name of a file with the bytes. */
      raw?: { file: string | null; contentType?: string; chunked: boolean };
      /**
       * How the caller stops: it leaves the loop after `chunks` chunks, aborts while it waits for the next one,
       * aborts when the file <id>.abort appears, as soon as there is a response, or before the call.
       */
      stop?: "break" | "abort" | "file" | "response" | "before";
      /** Default: 2. */
      chunks?: number;
    }
);

export type Outcome = {
  result?: unknown;
  status?: number;
  headers: Record<string, string>;
  setCookie: string[];
  body?: unknown;
  /** The chunks, and when they arrived. */
  chunks: { data: unknown; at: number }[];
  file?: { filename: string | undefined; contentType: string };
  error?: { name: string; message: string; code?: string; status?: number; data?: unknown };
  leftAt: number;
};

/** Reads <id>.json and writes <id>.outcome. */
export async function runJob(id: string): Promise<void> {
  const folder = process.env.DEMO_CASES_DIR; // only set by scripts/servers.mjs
  if (!folder || !/^[\w-]+$/.test(id)) notFound();
  const path = (name: string) => join(/* turbopackIgnore: true */ folder, name);

  const job: Job = JSON.parse(await readFile(path(`${id}.json`), "utf8"));
  const outcome: Outcome = { headers: {}, setCookie: [], chunks: [], leftAt: 0 };
  try {
    await run(job, outcome, path, id);
  } catch (error) {
    const { name, message } = error instanceof Error ? error : { name: "thrown", message: String(error) };
    outcome.error = { name, message };
    if (error instanceof BridgeError) {
      const { code, status, data } = error;
      Object.assign(outcome.error, { code, status, data });
    }
  }
  await writeFile(path(`${id}.temporary`), JSON.stringify(outcome));
  await rename(path(`${id}.temporary`), path(`${id}.outcome`));
}

async function run(job: Job, outcome: Outcome, path: (name: string) => string, id: string): Promise<void> {
  const api = (job.transport === "direct" ? direct : http)[job.runtime] as typeof http.go;
  if (job.all) {
    outcome.result = await (job.all === "calls" ? runCalls(api) : exchangeFiles(api));
    return;
  }

  const { operation, kind, input, stop, chunks = 2, raw } = job;
  let call: any = api;
  for (const name of operation.split(".")) call = call[name];

  const controller = new AbortController();
  const leave = () => {
    outcome.leftAt = Date.now();
    controller.abort();
  };
  const options = { headers: job.headers, ...(stop && stop !== "break" && { signal: controller.signal }) };
  let finished = false;
  if (stop === "before") leave();
  if (stop === "file") {
    void (async () => {
      while (!finished && !existsSync(path(`${id}.abort`))) await sleep(20);
      if (!finished) leave();
    })();
  }

  const body = raw && {
    body: raw.file === null ? null : new Uint8Array(await readFile(path(raw.file))),
    contentType: raw.contentType,
    chunked: raw.chunked,
  };
  let failure: { error: unknown } | undefined;
  const onResponse = () => void (stop === "response" && setTimeout(leave));
  const response = await observe(body, onResponse, async () => {
    try {
      if (kind === "json") {
        outcome.body = (await call.withMeta(input, options)).data;
      } else if (kind === "file") {
        const { blob, ...file } = await call(input, options);
        outcome.file = file;
        outcome.body = checksum(new Uint8Array(await blob.arrayBuffer()));
      } else {
        for await (const data of call.stream(input, options)) {
          outcome.chunks.push({ data, at: Date.now() });
          if (outcome.chunks.length !== chunks) continue;
          if (stop === "abort") setTimeout(leave, 50);
          if (stop !== "break") continue;
          outcome.leftAt = Date.now();
          break;
        }
      }
    } catch (error) {
      failure = { error };
    } finally {
      finished = true;
    }
  });
  if (response) {
    outcome.status = response.status;
    outcome.setCookie = response.headers.getSetCookie();
    outcome.headers = Object.fromEntries([...response.headers].filter(([name]) => name !== "set-cookie"));
  }
  if (failure) throw failure.error;
}

const checksum = (bytes: Uint8Array) => ({ size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
