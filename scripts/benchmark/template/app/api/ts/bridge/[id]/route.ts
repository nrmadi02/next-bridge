import { defineHandler } from "next-go-bridge/server";
import { body, params, query } from "../../schemas";

export const GET = defineHandler({
  params,
  query,
  handler: function getById({ params, query }) {
    return { id: params.id, limit: query.limit };
  },
});

export const POST = defineHandler({
  params,
  body,
  handler: function create({ params, body }) {
    return { id: params.id, ...body };
  },
});
