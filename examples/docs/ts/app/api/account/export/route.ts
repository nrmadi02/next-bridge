import { defineFile } from "next-go-bridge/server";
import { requireUser } from "@/lib/token-cookies";

export const GET = defineFile({
  before: requireUser,
  handler: async function download({ request }) {
    const user = await requireUser(request);
    return { filename: "export.txt", contentType: "text/plain", body: `data of ${user.name}` };
  },
});
