import { defineError, defineHandler } from "next-go-bridge/server";
import { api } from "@/lib/api.server";
import { postParams, updateBody } from "./schema";

const ErrLocked = defineError("LOCKED", 423);

export const GET = defineHandler({
  params: postParams,
  handler: async function getById({ params }) {
    // Calls a Go handler and returns its type.
    return { ...(await api.go.posts.getById(params.id)), readAt: new Date() };
  },
});

export const PATCH = defineHandler({
  params: postParams,
  body: updateBody,
  errors: [ErrLocked],
  // Calls the handler in ../../relay, which calls this one. One explicit return type is enough.
  handler: async function update({ params, body }): Promise<{ id: string; title: string }> {
    const relayed = await api.ts.relay.send({ body: { id: params.id } });
    return { id: relayed.id, title: body.title };
  },
});
