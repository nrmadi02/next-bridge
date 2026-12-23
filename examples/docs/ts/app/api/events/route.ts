import { defineHandler } from "next-go-bridge/server";
import { createBody } from "./schema";

export const POST = defineHandler({
  body: createBody,
  handler: async function create() {},
});
