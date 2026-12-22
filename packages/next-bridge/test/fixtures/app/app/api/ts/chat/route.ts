import { defineStream } from "next-bridge/server";
import { z } from "zod";

export const POST = defineStream({
  body: z.object({ prompt: z.string() }),
  handler: async function* chat({ body }) {
    yield { text: body.prompt, at: new Date() };
  },
});
