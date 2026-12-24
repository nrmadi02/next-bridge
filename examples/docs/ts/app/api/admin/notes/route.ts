import { defineHandler } from "next-go-bridge/server";
import { requireAdmin } from "@/lib/auth";
import { notes } from "@/lib/notes";

// #region list
export const GET = defineHandler({
  before: requireAdmin,
  handler: async function listAll({ request }) {
    await requireAdmin(request);
    return { items: [...notes.values()] };
  },
});
// #endregion
