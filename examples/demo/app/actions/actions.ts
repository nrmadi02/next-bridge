"use server";

import { api } from "@/lib/api.server";
import { type Outcome, type Runtime, runCalls } from "@/lib/calls";
import { readTicks, type TicksOptions, type TicksRead } from "@/lib/ticks";

// Arguments of a Server Action come from the client, so they can be anything.
const operations = (runtime: Runtime) => (runtime === "go" ? api.go : api.ts);

export async function runInAction(runtime: Runtime): Promise<Outcome[]> {
  return runCalls(operations(runtime));
}

/** Logs in and asks who is logged in, in the same action. */
export async function loginAndRead(runtime: Runtime, user: string): Promise<string> {
  const api = operations(runtime);
  await api.session.login({ body: { user } });
  const current = await api.session.current.safe();
  return current.ok ? current.data.user : current.error.code;
}

export async function setProbeCookie(runtime: Runtime, value: string): Promise<void> {
  await operations(runtime).lab.cookies.set({ body: { value } });
}

/** Leaves a stream that would never end. */
export async function readTicksInAction(runtime: Runtime, options: TicksOptions): Promise<TicksRead> {
  return readTicks(operations(runtime), options);
}

/** What each runtime reads if the cookie is forwarded by the server client. */
export async function readProbeCookie(): Promise<Record<Runtime, string | null>> {
  const [go, ts] = await Promise.all([api.go.lab.cookies.get(), api.ts.lab.cookies.get()]);
  return { go: go.value, ts: ts.value };
}
