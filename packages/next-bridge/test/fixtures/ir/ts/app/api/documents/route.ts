import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

export const POST = defineHandler({
  form: z.object({
    cover: z.file(),
    attachments: z.array(z.file()).max(5),
    preview: z.file().optional(),
    title: z.string().min(1),
    note: z.string().optional(),
  }),
  arrays: ["attachments"],
  maxBodySize: 20 * 1024 * 1024,
  handler: async function upload({ form }) {
    return { id: form.title, files: 1 + form.attachments.length };
  },
});
