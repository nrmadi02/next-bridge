import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { defineHandler, defineStream } from "next-go-bridge/server";
import { z } from "zod";

/** Counts the streams whose caller has left. */
let cancelled = 0;

export const GET = defineStream({
  query: z.object({
    limit: z.coerce.number<number>().int(),
    /** Keeps the stream open and silent after the last chunk, until the caller leaves. */
    hold: z.stringbool().optional(),
  }),
  handler: async function* watch({ query, signal }) {
    for (let index = 0; index < query.limit; index++) {
      yield { index };
      await sleep(300);
    }
    if (query.hold) {
      if (!signal.aborted) await once(signal, "abort");
      cancelled++;
    }
  },
});

export const POST = defineHandler({
  handler: function stopped() {
    return { count: cancelled };
  },
});
