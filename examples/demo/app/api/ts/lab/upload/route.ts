import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";
import { describeFile } from "@/lib/files";
import { file, queryBoolean, text } from "@/lib/schemas";

export const POST = defineHandler({
  form: z.object({
    title: text(1, 20),
    note: z.string().optional(),
    count: z.coerce.number<number>().pipe(z.int32().min(1)).optional(),
    flag: queryBoolean.optional(),
    tags: z.array(z.string()),
    file,
    extra: file.optional(),
    photos: z.array(file).optional(),
  }),
  arrays: ["tags", "photos"],
  handler: async function send({ form }) {
    return {
      title: form.title,
      note: form.note ?? null,
      count: form.count ?? 0,
      flag: form.flag ?? null,
      tags: form.tags,
      file: await describeFile(form.file),
      extra: form.extra ? await describeFile(form.extra) : null,
      photos: await Promise.all((form.photos ?? []).map(describeFile)),
    };
  },
});
