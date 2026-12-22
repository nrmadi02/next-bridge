import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";
import { describeFile } from "@/lib/files";
import { file } from "@/lib/schemas";

export const POST = defineHandler({
  /** `via` is "proxied" if proxy.ts matches the request. */
  params: z.object({ via: z.string() }),
  form: z.object({ file }),
  maxBodySize: 20 * 1024 * 1024,
  handler: function send({ form }) {
    return describeFile(form.file);
  },
});
