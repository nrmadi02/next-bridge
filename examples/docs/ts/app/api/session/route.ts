import { z } from "zod";
// #region current
import { defineHandler, ErrUnauthorized } from "next-go-bridge/server";

export const GET = defineHandler({
  handler: async function current({ request }) {
    const cookie = request.cookies.get("user");
    if (!cookie) throw ErrUnauthorized.new("You are not logged in");
    return { user: cookie.value };
  },
});
// #endregion

// #region login
export const POST = defineHandler({
  body: z.object({ user: z.string().regex(/^[a-zA-Z0-9]+$/) }),
  handler: async function login({ body, res }) {
    // A real app stores a signed or random session ID instead of the name.
    res.setCookie("user", body.user, { httpOnly: true });
  },
});
// #endregion
