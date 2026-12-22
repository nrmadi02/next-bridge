import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { defineFile, ErrNotFound } from "next-go-bridge/server";
import { z } from "zod";

export const GET = defineFile({
  params: z.object({ id: z.string().regex(/^[a-zA-Z0-9]+$/) }),
  handler: async function download({ params }) {
    const file = await open(join(tmpdir(), `document-${params.id}`)).catch(() => {
      throw ErrNotFound.new("There is no such document");
    });
    return {
      filename: "Résumé.pdf",
      contentType: "application/pdf",
      // The types of streams in Node.js and in browsers differ, so TypeScript needs the cast.
      body: Readable.toWeb(file.createReadStream()) as ReadableStream<Uint8Array>,
    };
  },
});
