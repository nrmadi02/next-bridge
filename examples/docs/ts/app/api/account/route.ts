import { randomBytes } from "node:crypto";
import { z } from "zod";
// #region current
import { defineHandler, ErrUnauthorized } from "next-go-bridge/server";
import { sessions } from "@/lib/sessions";

export const GET = defineHandler({
  handler: async function current({ request }) {
    const session = sessions.get(request.cookies.get("session")?.value ?? "");
    if (!session) throw ErrUnauthorized.new("You are not logged in");
    return { user: session.user };
  },
});
// #endregion

// A real app checks a password here.
export const POST = defineHandler({
  body: z.object({ user: z.string() }),
  handler: async function login({ body, res }) {
    const id = randomBytes(32).toString("hex");
    sessions.set(id, { user: body.user });
    res.setCookie("session", id, { httpOnly: true, sameSite: "lax" });
  },
});
