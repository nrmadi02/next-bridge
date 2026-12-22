import { defineHandler } from "next-bridge/server";

export const GET = defineHandler({
  handler: function get({ request }) {
    void request.headers; // read at request time, so the response is not prerendered
    return { nodeEnv: process.env.NODE_ENV as string };
  },
});
