import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Runtime } from "../lib/calls";

/**
 * Without a disconnect, a silent stream would first fail at a heartbeat, after 15 seconds. Stopping
 * takes milliseconds, but a shared CI machine may hang for a while.
 */
const MAX_DELAY = 5000;

export const serverLog = (mode: string) => join(import.meta.dirname, "../.next/test-logs", `${mode}.log`);

/** Waits until the server has logged `event` for this stream or file. Returns the time of it and the reason. */
export async function ticksLog(mode: string, runtime: Runtime, id: string, event: "started" | "stopped", timeout = 30_000) {
  const file = serverLog(mode);
  const line = new RegExp(`\\[\\w+\\] ${runtime} ${id} ${event} at (\\d+)(?: because: (.*))?$`, "gm");
  // Longer than MAX_DELAY, so that a late stop is reported with its delay. `next dev` may have to compile first.
  for (const deadline = Date.now() + timeout; Date.now() < deadline; await sleep(50)) {
    const found = [...(await readFile(file, "utf8")).matchAll(line)];
    if (found.length > 1) throw new Error(`${runtime} ${id} has ${event} ${found.length} times`);
    if (found[0]) return { at: Number(found[0][1]), reason: found[0][2] };
  }
  throw new Error(`The log of ${mode} does not say that ${runtime} ${id} has ${event}`);
}

/** Proves with the log of the server that the handler has stopped, because of the client, soon after `leftAt`. */
export async function expectStopped(mode: string, runtime: Runtime, id: string, leftAt: number): Promise<void> {
  const { at, reason } = await ticksLog(mode, runtime, id, "stopped");
  const delay = at - leftAt;
  console.log(`stopped after ${delay} ms: ${mode}, ${runtime}, ${id}`);
  const expected = runtime === "go" ? "context canceled" : "signal aborted";
  if (reason !== expected) throw new Error(`${runtime} ${id} has stopped because: ${reason}`);
  if (delay > MAX_DELAY) throw new Error(`${runtime} ${id} has stopped only after ${delay} ms`);
}

export const uniqueId = (name: string) => `${name.replace(/\W+/g, "-")}-${Math.random().toString(36).slice(2, 10)}`;
