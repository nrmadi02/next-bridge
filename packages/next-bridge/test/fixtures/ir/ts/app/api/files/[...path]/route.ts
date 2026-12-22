import { defineHandler } from "next-bridge/server";
import { z } from "zod";

const readParams = z.object({ path: z.array(z.string()) });

export const GET = defineHandler({
  params: readParams,
  handler: async function read({ params }) {
    return { segments: params.path };
  },
});
