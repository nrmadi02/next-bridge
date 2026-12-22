import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

// #region validate
export const POST = defineHandler({
  body: z
    .object({ startsOn: z.iso.date(), endsOn: z.iso.date() })
    .refine((body) => body.endsOn >= body.startsOn, "the event ends before it starts"),
  handler: async function create() {},
});
// #endregion
