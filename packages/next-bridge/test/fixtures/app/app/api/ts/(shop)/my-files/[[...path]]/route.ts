import { defineHandler } from "next-go-bridge/server";
import { readParams, readQuery } from "./schema";

export const GET = defineHandler({
  params: readParams,
  query: readQuery,
  arrays: ["tags"],
  handler: async function read({ params }) {
    return params.path ?? [];
  },
});
