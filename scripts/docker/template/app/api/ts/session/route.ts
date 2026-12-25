import { defineGuard, defineHandler, ErrUnauthorized } from "next-go-bridge/server";
import { z } from "zod";

/** Trusts the cookie, which is the name of the user. Never do this in a real app. */
const requireUser = defineGuard(async (request) => {
  const cookie = request.cookies.get("__Host-session");
  if (!cookie) throw ErrUnauthorized.new("You are not logged in");
  return { name: cookie.value };
});

export const POST = defineHandler({
  body: z.object({ name: z.string() }),
  handler: function login({ body, res }) {
    // A browser only accepts this name with HTTPS.
    res.setCookie("__Host-session", body.name, { path: "/", httpOnly: true, secure: true, sameSite: "lax" });
    return { name: body.name };
  },
});

export const GET = defineHandler({
  before: requireUser,
  handler: async function current({ request }) {
    return requireUser(request);
  },
});

export const PUT = defineHandler({
  before: requireUser,
  form: z.object({ file: z.file() }),
  handler: async function upload({ request, form }) {
    const user = await requireUser(request);
    return { user: user.name, size: form.file.size };
  },
});
