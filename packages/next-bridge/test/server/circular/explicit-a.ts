import { defineHandler } from "../../../src/server/index";
import { api } from "./api";

export const GET = defineHandler({
  handler: async function explicit({ request }): Promise<{ from: string; at: Date; b?: string }> {
    // Only the outermost call asks the other handler, or the two would call each other forever.
    const nested = request.headers.has("x-nested");
    return { from: "a", at: new Date(), b: nested ? undefined : (await api.b.inferred()).from };
  },
});
