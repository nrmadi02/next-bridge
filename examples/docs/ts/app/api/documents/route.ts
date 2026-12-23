import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

export const POST = defineHandler({
  form: z.object({
    title: z.string().min(1).max(100),
    file: z.file(),
    attachments: z.array(z.file()).max(5).optional(),
  }),
  arrays: ["attachments"],
  maxBodySize: 5 * 1024 * 1024, // 5 MB for the whole form
  handler: async function upload({ form }) {
    const id = randomBytes(16).toString("hex"); // not the name from the browser, which could be anything
    await writeFile(join(tmpdir(), `document-${id}`), Buffer.from(await form.file.arrayBuffer()));
    return { id, name: form.file.name, size: form.file.size, attachments: form.attachments?.length ?? 0 };
  },
});
