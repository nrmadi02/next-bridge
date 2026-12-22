import { defineHandler } from "next-go-bridge/server";
import { connection } from "next/server";

export const GET = defineHandler({
  handler: async function ping() {
    await connection(); // with Cache Components, never store the result during `next build`
    return { checkedAt: new Date() };
  },
});
