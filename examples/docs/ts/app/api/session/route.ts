import { requireUser } from "@/lib/auth";
// #region session
import { defineHandler, ErrUnauthorized } from "next-go-bridge/server";
import { z } from "zod";
import { cookieOptions } from "@/lib/session-cookie";
import { endSession, newSession } from "@/lib/sessions";
import { checkPassword } from "@/lib/users";

export const POST = defineHandler({
  body: z.object({ user: z.string().max(100), password: z.string().max(100) }),
  handler: async function login({ body, res }) {
    const user = await checkPassword(body.user, body.password);
    if (!user) throw ErrUnauthorized.new("The name or the password is wrong");
    res.setCookie("session", await newSession(user), cookieOptions);
  },
});

export const DELETE = defineHandler({
  handler: async function logout({ request, res }) {
    const id = request.cookies.get("session")?.value;
    if (id) await endSession(id);
    res.setCookie("session", "", { ...cookieOptions, maxAge: 0 }); // the browser deletes the cookie
  },
});
// #endregion

export const GET = defineHandler({
  before: requireUser,
  handler: async function current({ request }) {
    const user = await requireUser(request);
    return { user: user.name };
  },
});
