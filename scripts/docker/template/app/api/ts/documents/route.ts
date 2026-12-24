import { setTimeout as sleep } from "node:timers/promises";
import { defineFile, defineHandler } from "next-go-bridge/server";
import { z } from "zod";

export const POST = defineHandler({
  form: z.object({ file: z.file() }),
  handler: async function upload({ form }) {
    return { size: (await form.file.arrayBuffer()).byteLength };
  },
});

export const GET = defineFile({
  query: z.object({
    size: z.coerce.number<number>().int(),
    /** Fails after `size` bytes. */
    broken: z.stringbool().optional(),
  }),
  handler: function download({ query }) {
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(new Uint8Array(query.size).fill("x".charCodeAt(0)));
        } else if (query.broken) {
          await sleep(500); // the start of the file has to arrive first
          controller.error(new Error("this download breaks on purpose"));
        } else {
          controller.close();
        }
      },
    });
    return { filename: "document.txt", body };
  },
});
