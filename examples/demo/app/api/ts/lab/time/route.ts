import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

export const GET = defineHandler({
  handler: function get() {
    return {
      withMilliseconds: new Date("2026-01-02T03:04:05.678Z"),
      wholeSecond: new Date("2026-01-02T03:04:05Z"),
    };
  },
});

export const POST = defineHandler({
  body: z.object({ at: z.iso.datetime({ offset: true }) }),
  handler: function parse({ body }) {
    return { seconds: Math.floor(Date.parse(body.at) / 1000) };
  },
});
