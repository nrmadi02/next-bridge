import { defineHandler } from "next-go-bridge/server";
import * as schemas from "@/app/api/ts/relay/schema";
import { api } from "@/lib/api.server";

export const POST = defineHandler({
  body: schemas.relay["send-body"],
  handler: async function send({ body }) {
    return await api.ts.posts.update({ id: body.id, body: { title: "relayed" } });
  },
});
