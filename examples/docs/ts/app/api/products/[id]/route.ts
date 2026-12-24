import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";
import { updateBody } from "../schema";

export const GET = defineHandler({
  params: z.object({ id: z.string() }),
  handler: async function getById({ params }) {
    return { id: params.id, name: "Lamp", price: 20 };
  },
});

export const PATCH = defineHandler({
  params: z.object({ id: z.string() }),
  body: updateBody,
  handler: async function update({ params, body }) {
    return { id: params.id, name: body.name, price: body.price };
  },
});
