import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";
import { requireUser } from "@/lib/token-cookies";

export const GET = defineHandler({
  before: requireUser,
  handler: async function current({ request }) {
    return { user: (await requireUser(request)).name, note: "" };
  },
});

export const PATCH = defineHandler({
  before: requireUser,
  body: z.object({ note: z.string() }),
  handler: async function update({ request, body }) {
    return { user: (await requireUser(request)).name, note: body.note };
  },
});
