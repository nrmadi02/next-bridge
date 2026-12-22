import { defineHandler } from "next-go-bridge/server";

export const POST = defineHandler({
  handler: function send({ res }) {
    res.status(202);
    res.headers.set("X-Demo", "yes");
    res.headers.set("Cache-Control", "private, max-age=5");
    res.headers.set("Content-Type", "text/plain");
    res.setCookie("first", "abc123", { maxAge: 60, httpOnly: true, secure: true, sameSite: "strict" });
    res.setCookie("second", "2", { path: "/api" });
    return { ok: true };
  },
});

export const DELETE = defineHandler({
  handler: function sendNothing({ res }) {
    res.status(202);
    res.headers.set("X-Demo", "yes");
  },
});
