import { setTimeout as sleep } from "node:timers/promises";
import { defineStream } from "next-go-bridge/server";

export const GET = defineStream({
  /** Quiet for longer than the 15 seconds after which the server sends a heartbeat. */
  handler: async function* rest({ signal }) {
    yield { at: Date.now() };
    await sleep(16_000, undefined, { signal });
    yield { at: Date.now() };
  },
});
