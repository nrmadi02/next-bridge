import { defineGuard, ErrUnauthorized } from "next-go-bridge/server";

/** The TypeScript twin of internal/auth. The cookie is the user name without a signature. Never do this in a real app. */
export const requireUser = defineGuard(async (request, res) => {
  const cookie = request.cookies.get("session");
  if (!cookie) throw ErrUnauthorized.new("You are not logged in");
  res.headers.set("X-User", cookie.value);
  res.setCookie("renewed", cookie.value);
  return { name: cookie.value };
});
