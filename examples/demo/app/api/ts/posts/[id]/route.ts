import { defineHandler } from "next-go-bridge/server";
import { ErrLocked, ErrVersionConflict, getPost, type Post, removePost, savePost } from "@/lib/posts";
import { postParams, updateBody } from "./schema";

export const GET = defineHandler({
  params: postParams,
  handler: async function getById({ params }) {
    return getPost(params.id);
  },
});

export const PATCH = defineHandler({
  params: postParams,
  body: updateBody,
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
  params: postParams,
  handler: async function remove({ params }) {
    await removePost(params.id);
  },
});
