import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

export const GET = defineHandler({
  params: z.object({ path: z.array(z.string()) }),
  handler: function read({ params }) {
    return { path: params.path };
  },
});
