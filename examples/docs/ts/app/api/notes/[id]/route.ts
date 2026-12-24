// #region remove
import { defineHandler, ErrForbidden, ErrNotFound } from "next-go-bridge/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { notes } from "@/lib/notes";

export const DELETE = defineHandler({
  before: requireUser,
  params: z.object({ id: z.string().max(64) }),
  handler: async function remove({ request, params }) {
    const user = await requireUser(request);
    const note = notes.get(params.id);
    if (!note) throw ErrNotFound.new("There is no such note");
    if (note.owner !== user.name && user.role !== "admin") {
      throw ErrForbidden.new("This is not your note");
    }
    notes.delete(note.id);
  },
});
// #endregion
