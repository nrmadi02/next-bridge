import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

export const GET = defineHandler({
  params: z.object({ path: z.array(z.string()).optional() }),
  query: z.object({ tags: z.array(z.string()).optional() }),
  arrays: ["tags"],
  handler: async function read({ params }) {
    return params.path ?? [];
  },
});
