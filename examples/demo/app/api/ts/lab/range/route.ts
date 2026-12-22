import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

export const POST = defineHandler({
  body: z
    .object({ from: z.int32(), to: z.int32() })
    .refine(({ from, to }) => from <= to, "from must not be after to"),
  handler: function check({ body }) {
    return body;
  },
});
