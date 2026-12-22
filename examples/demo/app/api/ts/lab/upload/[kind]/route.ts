import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";
import { file } from "@/lib/schemas";

export const POST = defineHandler({
  /** `kind` says how the handler ends. */
  params: z.object({ kind: z.string() }),
  form: z.object({ file: file.optional() }),
  maxBodySize: 3 * 1024 * 1024,
  handler: function finish({ params: { kind }, form }) {
    if (kind === "error") throw new Error("secret detail");
    if (kind === "panic") throw "secret detail";
    return { size: form.file?.size ?? 0 };
  },
});
