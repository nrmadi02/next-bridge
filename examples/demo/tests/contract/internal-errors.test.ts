import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { serverLog, uniqueId } from "../ticks";
import { send } from "./http";
import { type From, prepare, run, type Transport } from "./jobs";
import { servers } from "./servers";

// `instrumentation.ts` registers a listener with `onInternalError`. Next.js bundles that file apart from the
// routes and the pages, so only a real server can show that the listener is called.

const failures = [
  { what: "a handler", path: "/lab/errors/ordinary", status: 500 },
  { what: "a stream after two chunks", path: "/lab/events/ordinary?after=2", status: 200 },
];

/** How often the listener was called for the request with this ID. */
const reports = async (mode: string, id: string) =>
  (await readFile(serverLog(mode), "utf8")).split(`[reported] ${id}: secret detail\n`).length - 1;

test.each(servers.flatMap((server) => failures.map((failure) => ({ ...server, ...failure }))))(
  "$mode, HTTP: the listener gets the error of $what",
  async ({ mode, url, path, status }) => {
    const id = uniqueId("http");
    expect((await send(url, { path: `/api/ts${path}`, headers: { "x-report-id": id } })).status).toBe(status);
    await expect.poll(() => reports(mode, id), { timeout: 5000 }).toBe(1);
  },
);

const callers = (["Server Component", "Server Action"] as From[]).flatMap((from) =>
  (["direct", "http"] as Transport[]).map((transport) => ({ from, transport })),
);
test.each(servers.flatMap((server) => callers.flatMap((caller) => failures.map((failure) => ({ ...server, ...caller, ...failure })))))(
  "$mode, $from, $transport: the listener gets the error of $what",
  async ({ what: _, from, transport, path, status, ...server }) => {
    const id = uniqueId("call");
    const ran = await run(server, from, prepare({ path, headers: { "x-report-id": id } }), { transport });
    expect(ran).toMatchObject({ status, error: { code: "INTERNAL_SERVER_ERROR" } });
    expect(ran.requests).toHaveLength(transport === "direct" ? 0 : 1);
    await expect.poll(() => reports(server.mode, id), { timeout: 5000 }).toBe(1);
  },
);
