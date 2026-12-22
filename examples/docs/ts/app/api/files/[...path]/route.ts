import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

export const GET = defineHandler({
  params: z.object({ path: z.array(z.string()) }),
  handler: async function read({ params }) {
    return { segments: params.path };
  },
});
