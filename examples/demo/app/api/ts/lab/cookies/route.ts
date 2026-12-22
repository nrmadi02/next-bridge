import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

const COOKIE = "probe";

export const GET = defineHandler({
  handler: function get({ request }) {
    return { value: request.cookies.get(COOKIE)?.value ?? null };
  },
});

export const PUT = defineHandler({
  body: z.object({ value: z.string() }),
  handler: function set({ body, res }) {
    res.setCookie(COOKIE, body.value);
  },
});
