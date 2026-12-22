import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { defineStream } from "next-go-bridge/server";
import { z } from "zod";
import { text } from "@/lib/schemas";

const integer = z.coerce.number<number>().pipe(z.int32());

export const GET = defineStream({
  query: z.object({
    /** Names this stream in the log of the server. */
    id: text(1, 100),
    /** The time between two chunks in milliseconds. */
    every: integer.pipe(z.number().max(1000)).optional(),
    /** The number of chunks after which the stream stays open, but says nothing more. */
    limit: integer.optional(),
  }),
  /** Never ends by itself. The log shows when the handler has stopped, and why. */
  handler: async function* watch({ query: { id, every = 0, limit = Infinity }, request, signal }) {
    console.log(`[ticks] ts ${id} started at ${Date.now()}`);
    try {
      const probe = request.cookies.get("probe")?.value ?? null;
      for (let index = 0; index < limit; index++) {
        yield { index, at: Date.now(), probe };
        await sleep(every, undefined, { signal });
      }
      if (!signal.aborted) await once(signal, "abort");
    } finally {
      console.log(`[ticks] ts ${id} stopped at ${Date.now()} because: ${signal.aborted ? "signal aborted" : "no signal"}`);
    }
  },
});
