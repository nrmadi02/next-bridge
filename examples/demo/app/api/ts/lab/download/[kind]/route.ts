import { defineError, defineFile, ErrNotFound } from "next-go-bridge/server";
import { z } from "zod";
import { createBody } from "@/lib/files";
import { queryBoolean } from "@/lib/schemas";

const ErrStock = defineError<{ available: number }>()("OUT_OF_STOCK", 409);

export const GET = defineFile({
  /** `kind` says what happens after `size` bytes. */
  params: z.object({ kind: z.string() }),
  query: z.object({
    size: z.coerce.number<number>().pipe(z.int32().min(0)).optional(),
    name: z.string().optional(),
    type: z.string().optional(),
    inline: queryBoolean.optional(),
    /** Names this file in the log of the server. */
    id: z.string().optional(),
  }),
  errors: [ErrStock],
  handler: function open({ params: { kind }, query: { size = 0, name, type, inline, id }, request: { signal }, res }) {
    if (kind === "not-found") throw ErrNotFound.new("not found");
    if (kind === "headers") {
      res.status(202);
      res.headers.set("X-Demo", "yes");
      res.headers.set("Cache-Control", "private, max-age=5");
      res.headers.set("Content-Type", "text/html");
      res.headers.set("Content-Disposition", "inline");
      res.headers.set("Content-Length", "1");
      res.setCookie("first", "abc123", { maxAge: 60, httpOnly: true });
      res.setCookie("second", "2", { path: "/api" });
    }
    const end = async () => {
      if (kind === "error") throw new Error("secret detail");
      if (kind === "panic") throw "secret detail";
      if (kind === "domain") throw ErrStock.new({ available: 2 }, "Only 2 left");
      if (kind === "endless") await new Promise(() => {}); // until the SDK cancels the body
    };
    return { filename: name, contentType: type, inline, body: createBody({ id, size, signal, end }) };
  },
});
