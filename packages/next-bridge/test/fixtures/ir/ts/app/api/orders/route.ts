import { defineHandler } from "next-go-bridge/server";
import createBody from "./schema";

export const POST = defineHandler({
  body: createBody,
  handler: async function create({ body }) {
    return { id: "o_1", items: body.items, shipping: body.shipping, note: body.note, shippedAt: null };
  },
});
