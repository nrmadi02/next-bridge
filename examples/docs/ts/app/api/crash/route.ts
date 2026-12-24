import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

/** For the test of instrumentation.ts: a handler with a bug. */
export const POST = defineHandler({
  body: z.object({ message: z.string() }),
  handler: async function crash({ body }) {
    throw new Error(body.message);
  },
});
