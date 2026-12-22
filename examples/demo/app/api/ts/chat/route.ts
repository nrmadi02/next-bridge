import { setTimeout as sleep } from "node:timers/promises";
import { defineError, defineStream } from "next-go-bridge/server";
import { z } from "zod";
import { text } from "@/lib/schemas";

const ErrFiltered = defineError<{ word: string }>()("CONTENT_FILTERED", 422);

export const POST = defineStream({
  body: z.object({ prompt: text(1, 1000) }),
  errors: [ErrFiltered],
  /** Streams the prompt back word by word, like a language model that has little to say. */
  handler: async function* send({ body, signal }) {
    for (const [index, word] of body.prompt.split(/\s+/).filter(Boolean).entries()) {
      if (word === "secret") throw ErrFiltered.new({ word }, "The answer was stopped by a filter");
      yield { index, text: word };
      await sleep(20, undefined, { signal }); // rejects when the client is gone
    }
  },
});
