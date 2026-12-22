import { defineFile } from "next-go-bridge/server";
import { z } from "zod";
import { ErrLocked } from "@/lib/errors";

export const GET = defineFile({
  params: z.object({ id: z.string() }),
  query: z.object({ inline: z.stringbool().optional() }),
  errors: [ErrLocked],
  handler: async function download({ params, query }) {
    return { filename: `${params.id}.txt`, body: "text", inline: query.inline };
  },
});
