import { defineError, defineHandler } from "next-go-bridge/server";
import { z } from "zod";

// #region options
const ErrBusy = defineError("REPORTS_BUSY", 503);

export const POST = defineHandler({
  body: z.object({ name: z.string() }),
  errors: [ErrBusy],
  maxBodySize: 64 * 1024,
  trustedOrigins: ["https://admin.example.com"],
  handler: async function create({ body }) {
    if (body.name === "busy") throw ErrBusy.new("Try again later");
    return { name: body.name };
  },
});
// #endregion
