import { setTimeout as sleep } from "node:timers/promises";
import { defineError, defineStream } from "next-go-bridge/server";
import { z } from "zod";

const ErrFiltered = defineError<{ word: string }>()("CONTENT_FILTERED", 422);

export const POST = defineStream({
  body: z.object({ prompt: z.string().min(1).max(1000) }),
  errors: [ErrFiltered],
  // Sends the prompt back, one word at a time.
  handler: async function* send({ body, signal }) {
    for (const word of body.prompt.split(/\s+/).filter(Boolean)) {
      if (word === "secret") throw ErrFiltered.new({ word }, "The answer was stopped by a filter");
      yield { text: word };
      await sleep(100, undefined, { signal }); // stops waiting when the client is gone
    }
  },
});
