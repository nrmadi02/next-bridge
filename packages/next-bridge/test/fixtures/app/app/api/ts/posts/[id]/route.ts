import { defineError, defineHandler } from "next-go-bridge/server";
import { z } from "zod";
import { api } from "@/lib/api.server";

const ErrLocked = defineError("LOCKED", 423);

export const GET = defineHandler({
  params: z.object({ id: z.string() }),
  handler: async function getById({ params }) {
    // Calls a Go handler and returns its type.
    return { ...(await api.go.posts.getById(params.id)), readAt: new Date() };
  },
});

export const PATCH = defineHandler({
  params: z.object({ id: z.string() }),
  body: z.object({ title: z.string() }),
  errors: [ErrLocked],
  // Calls the handler in ../../relay, which calls this one. One explicit return type is enough.
  handler: async function update({ params, body }): Promise<{ id: string; title: string }> {
    const relayed = await api.ts.relay.send({ body: { id: params.id } });
    return { id: relayed.id, title: body.title };
  },
});
