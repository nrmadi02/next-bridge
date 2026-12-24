import { defineError, defineHandler } from "next-go-bridge/server";
import { createBody } from "./schema";

const ErrNameTaken = defineError("NAME_TAKEN", 409);

export const POST = defineHandler({
  body: createBody,
  errors: [ErrNameTaken],
  handler: async function create({ body }) {
    if (body.name === "Desk") throw ErrNameTaken.new("There is already a product with this name");
    return { id: "43" };
  },
});
