import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

export const POST = defineHandler({
  body: z.object({ text: z.string() }),
  maxBodySize: 64,
  trustedOrigins: ["https://admin.example.com"],
  handler: function send({ body }) {
    return { text: body.text };
  },
});
