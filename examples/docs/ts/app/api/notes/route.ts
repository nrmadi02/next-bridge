// #region list
import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { addNote, notes } from "@/lib/notes";
// #endregion
import { createBody } from "./schema";

// #region list

export const GET = defineHandler({
  query: z.object({ search: z.string().max(100).optional() }),
  handler: async function list({ request, query: { search = "" } }) {
    const user = await requireUser(request);
    const items = [...notes.values()].filter((note) => note.owner === user.name && note.text.includes(search));
    return { items };
  },
});
// #endregion

export const POST = defineHandler({
  body: createBody,
  handler: async function create({ request, body }) {
    const user = await requireUser(request);
    return addNote(user.name, body.text);
  },
});
