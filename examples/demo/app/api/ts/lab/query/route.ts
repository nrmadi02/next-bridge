import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";
import { queryBoolean } from "@/lib/schemas";

const integer = z.coerce.number<number>().pipe(z.int32());

export const GET = defineHandler({
  query: z
    .object({
      q: z.string(),
      page: z.coerce.number<number>().pipe(z.int32().min(1)).optional(),
      strict: queryBoolean.optional(),
      tags: z.array(z.string()),
      labels: z.array(z.string()).optional(),
      from: integer.optional(),
      to: integer.optional(),
    })
    .refine(({ from, to }) => from === undefined || to === undefined || from <= to, "from must not be after to"),
  arrays: ["tags", "labels"],
  handler: function search({ query }) {
    return {
      q: query.q,
      page: query.page ?? 0,
      strict: query.strict ?? null,
      tags: query.tags,
      labels: query.labels,
    };
  },
});
