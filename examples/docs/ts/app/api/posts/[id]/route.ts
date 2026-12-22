// #region errors
import { defineError } from "next-go-bridge/server";
// #endregion
// #region quick-start
import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

export const GET = defineHandler({
  params: z.object({ id: z.string().max(20) }),
  handler: async function getById({ params }) {
    return { id: params.id, title: `Post ${params.id}` };
  },
});
// #endregion

// #region errors

const ErrLocked = defineError<{ lockedBy: string }>()("POST_LOCKED", 423);

export const PATCH = defineHandler({
  params: z.object({ id: z.string() }),
  body: z.object({ title: z.string().min(3).max(100) }),
  errors: [ErrLocked],
  handler: async function update({ params, body }) {
    if (params.id === "1") throw ErrLocked.new({ lockedBy: "Ann" }, "The post is locked");
    return { id: params.id, title: body.title };
  },
});
// #endregion
