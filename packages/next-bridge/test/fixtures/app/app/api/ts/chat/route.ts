import { defineStream } from "next-go-bridge/server";
import chatBody from "@/app/api/ts/chat/schema";

export const POST = defineStream({
  body: chatBody,
  handler: async function* chat({ body }) {
    yield { text: body.prompt, at: new Date() };
  },
});
