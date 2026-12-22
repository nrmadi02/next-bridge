import { defineError, defineStream, ErrNotFound } from "next-go-bridge/server";
import { z } from "zod";

const ErrStock = defineError<{ available: number; warehouses: string[] }>()("OUT_OF_STOCK", 409);
const ErrTeapot = defineError("TEAPOT", 418);
const ErrUnregistered = defineError("UNREGISTERED", 409);

export const GET = defineStream({
  params: z.object({ kind: z.string() }),
  /** `after` is the number of chunks before the stream ends in the way that `kind` says. */
  query: z.object({ after: z.coerce.number<number>().pipe(z.int32().max(10)).optional() }),
  errors: [ErrStock, ErrTeapot],
  handler: async function* play({ params: { kind }, query: { after = 0 }, res }) {
    if (kind === "headers") {
      res.status(202);
      res.headers.set("X-Demo", "yes");
      res.headers.set("Content-Type", "text/plain");
      res.headers.set("Cache-Control", "public, max-age=60");
      res.setCookie("first", "abc123", { maxAge: 60, httpOnly: true });
      res.setCookie("second", "2", { path: "/api" });
    }
    for (let index = 0; index < after; index++) {
      yield { index, text: '<b> & "✓😀"\r\n\ndata: x\u2028', note: null as string | null };
    }
    switch (kind) {
      case "headers":
        res.status(201);
        res.headers.set("X-Demo", "late");
        res.setCookie("late", "1");
        break;
      case "not-found":
        throw ErrNotFound.new("not found");
      case "domain-with-data":
        throw ErrStock.new({ available: 2, warehouses: [] }, "Only 2 left");
      case "domain-without-data":
        throw ErrTeapot.new("I am a teapot");
      case "unregistered":
        throw ErrUnregistered.new("secret detail");
      case "ordinary":
        throw new Error("secret detail");
      case "panic":
        throw "secret detail";
    }
  },
});
