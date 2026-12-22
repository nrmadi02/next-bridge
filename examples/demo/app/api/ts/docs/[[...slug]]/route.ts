import { defineHandler } from "next-bridge/server";
import { z } from "zod";

export const GET = defineHandler({
  params: z.object({ slug: z.array(z.string()).optional() }),
  handler: function show({ params }) {
    return { slug: params.slug ?? [] };
  },
});
