import { defineGuard } from "next-go-bridge/server";
import { requireUser } from "./auth";
import { extendSession, sessionLifetime } from "./sessions";

// #region cookie
/** The options of the session cookie. */
export const cookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV !== "development",
  maxAge: sessionLifetime,
} as const;
// #endregion

// #region keep
/** Does the same as requireUser, and the session starts its lifetime again. */
export const keepSession = defineGuard(async (request, res) => {
  const user = await requireUser(request);
  const id = request.cookies.get("session")!.value; // requireUser has read it
  await extendSession(id);
  res.setCookie("session", id, cookieOptions);
  return user;
});
// #endregion
