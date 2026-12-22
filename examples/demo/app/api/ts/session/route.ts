import { defineHandler, ErrUnauthorized } from "next-go-bridge/server";
import { z } from "zod";

// The cookie is the user name, without a signature. Never do this in a real app.
const COOKIE = "session";

export const GET = defineHandler({
  handler: function current({ request }) {
    const cookie = request.cookies.get(COOKIE);
    if (!cookie) throw ErrUnauthorized.new("You are not logged in");
    return { user: cookie.value };
  },
});

export const POST = defineHandler({
  body: z.object({ user: z.string().regex(/^[a-zA-Z0-9]+$/) }),
  handler: function login({ body, res }) {
    res.setCookie(COOKIE, body.user, { maxAge: 3600, httpOnly: true, sameSite: "lax" });
    return { user: body.user };
  },
});

export const DELETE = defineHandler({
  handler: function logout({ res }) {
    res.setCookie(COOKIE, "", { maxAge: 0 });
  },
});
