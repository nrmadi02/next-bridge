// #region auth
import { defineHandler, ErrUnauthorized } from "next-go-bridge/server";
import { z } from "zod";
import { deleteCookies, setCookies } from "@/lib/token-cookies";
import { endLogin, renewTokens, startLogin } from "@/lib/tokens";
import { checkPassword } from "@/lib/users";

export const POST = defineHandler({
  body: z.object({ user: z.string().max(100), password: z.string().max(100) }),
  handler: async function login({ body, res }) {
    const user = await checkPassword(body.user, body.password);
    if (!user) throw ErrUnauthorized.new("The name or the password is wrong");
    setCookies(res, await startLogin(user));
  },
});

export const PUT = defineHandler({
  handler: async function refresh({ request, res }) {
    const token = request.cookies.get("refresh_token")?.value;
    const tokens = token && (await renewTokens(token));
    if (!tokens) throw ErrUnauthorized.new("Log in again");
    setCookies(res, tokens);
  },
});

export const DELETE = defineHandler({
  handler: async function logout({ request, res }) {
    const token = request.cookies.get("refresh_token")?.value;
    if (token) await endLogin(token);
    deleteCookies(res);
  },
});
// #endregion
