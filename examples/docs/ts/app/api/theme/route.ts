import { z } from "zod";
// #region current
import { defineHandler } from "next-go-bridge/server";

export const GET = defineHandler({
  handler: async function current({ request }) {
    return { dark: request.cookies.get("theme")?.value === "dark" };
  },
});
// #endregion

// #region save
export const PUT = defineHandler({
  body: z.object({ dark: z.boolean() }),
  handler: async function save({ body, res }) {
    res.setCookie("theme", body.dark ? "dark" : "light", { maxAge: 365 * 24 * 60 * 60 });
  },
});
// #endregion
