import { defineStream } from "next-go-bridge/server";
import { z } from "zod";
import { ErrLocked } from "@/lib/errors";
import { chatBody } from "@/lib/schemas";

export const POST = defineStream({
  params: z.object({ room: z.string() }),
  body: chatBody,
  errors: [ErrLocked],
  handler: async function* chat({ body }) {
    yield { text: body.prompt };
  },
});
