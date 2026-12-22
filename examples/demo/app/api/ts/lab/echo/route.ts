import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";
import { text } from "@/lib/schemas";

export const POST = defineHandler({
  body: z.object({
    text: text(3, 20),
    count: z.int32().min(0),
    ratio: z.number().nullish(),
    flag: z.boolean().optional(),
    items: z.array(z.object({ name: text(2, Infinity), quantity: z.int32().min(1) })).max(3),
    labels: z.record(z.string(), z.string()).optional(),
    extra: z.unknown().optional(),
  }),
  handler: function send({ body }) {
    return {
      text: body.text,
      count: body.count,
      ratio: body.ratio ?? null,
      flag: body.flag ?? false,
      items: body.items,
      labels: body.labels ?? {},
      // `unknown ?? null` has the type `{} | null`.
      extra: (body.extra ?? null) as unknown,
    };
  },
});

export const PUT = defineHandler({
  body: z.object({ text: z.string() }).nullish(),
  handler: function sendOptional({ body }) {
    return { text: body?.text ?? null };
  },
});
