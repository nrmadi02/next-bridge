import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";
import { ErrLocked, ErrVersionConflict, getPost, type Post, removePost, savePost } from "@/lib/posts";
import { text, uuid } from "@/lib/schemas";

const params = z.object({ id: uuid });

export const GET = defineHandler({
  params,
  handler: async function getById({ params }) {
    return getPost(params.id);
  },
});

export const PATCH = defineHandler({
  params,
  body: z.object({
    title: text(3, 100),
    note: text(0, 500).nullish(),
    version: z.int32(),
  }),
  errors: [ErrLocked, ErrVersionConflict],
  // Needs the version that the caller has seen, so nobody overwrites the edit of another user.
  handler: async function update({ params, body }) {
    const post = await getPost(params.id);
    if (post.locked) throw ErrLocked.new("The post is locked");
    if (post.version !== body.version) {
      throw ErrVersionConflict.new({ current: post.version }, "The post has changed");
    }
    const edited: Post = {
      ...post,
      title: body.title,
      note: body.note ?? null,
      version: post.version + 1,
      editedAt: new Date(),
    };
    await savePost(edited);
    return edited;
  },
});

export const DELETE = defineHandler({
  params,
  handler: async function remove({ params }) {
    await removePost(params.id);
  },
});
