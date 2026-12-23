import { randomUUID } from "node:crypto";
import { defineHandler } from "next-go-bridge/server";
import { listPosts, type Post, savePost } from "@/lib/posts";
import { createBody, listQuery } from "./schema";

export const GET = defineHandler({
  query: listQuery,
  arrays: ["tags"],
  // Returns the posts that have the status and all of the tags.
  handler: async function list({ query: { status, tags = [], limit } }) {
    const found = (await listPosts()).filter(
      (post) => (!status || post.status === status) && tags.every((tag) => post.tags.includes(tag)),
    );
    return { items: found.slice(0, limit), total: found.length };
  },
});

export const POST = defineHandler({
  body: createBody,
  handler: async function create({ body, res }) {
    const post: Post = {
      id: randomUUID(),
      title: body.title,
      status: body.status,
      tags: body.tags,
      note: body.note ?? null,
      version: 1,
      locked: false,
      createdAt: new Date(),
    };
    await savePost(post);
    res.status(201);
    res.headers.set("X-Post-Id", post.id);
    // The bundle test looks for this text, which must never be in the browser.
    res.headers.set("X-Written-In", "the route file of the posts in TypeScript");
    return post;
  },
});
