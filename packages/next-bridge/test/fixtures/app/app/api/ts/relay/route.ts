import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";
import { api } from "@/lib/api.server";

export const POST = defineHandler({
  body: z.object({ id: z.string() }),
  handler: async function send({ body }) {
    return await api.ts.posts.update({ id: body.id, body: { title: "relayed" } });
  },
});
