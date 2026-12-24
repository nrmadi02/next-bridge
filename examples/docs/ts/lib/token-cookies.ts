// #region cookies
import { defineGuard, ErrUnauthorized, type HandlerResponse } from "next-go-bridge/server";
import { findUser, type Tokens } from "./tokens";

/** Returns the user who sent the request, or throws an UNAUTHORIZED error. */
export const requireUser = defineGuard(async (request) => {
  const token = request.cookies.get("access_token")?.value;
  const user = token && (await findUser(token));
  if (!user) throw ErrUnauthorized.new("You are not logged in");
  return user;
});

const options = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV !== "development",
} as const;

/** Sends the tokens to the browser. A cookie disappears when its token expires. */
export function setCookies(res: HandlerResponse, tokens: Tokens) {
  res.setCookie("access_token", tokens.access, { ...options, maxAge: tokens.accessLifetime });
  res.setCookie("refresh_token", tokens.refresh, { ...options, maxAge: tokens.loginLifetime });
}

/** Removes the tokens from the browser. */
export function deleteCookies(res: HandlerResponse) {
  res.setCookie("access_token", "", { ...options, maxAge: 0 });
  res.setCookie("refresh_token", "", { ...options, maxAge: 0 });
}
// #endregion
