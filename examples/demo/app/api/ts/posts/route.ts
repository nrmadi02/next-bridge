import { randomUUID } from "node:crypto";
import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";
import { listPosts, type Post, savePost } from "@/lib/posts";
import { text } from "@/lib/schemas";

const status = z.enum(["draft", "published"]);

export const GET = defineHandler({
  query: z.object({
    status: status.optional(),
    tags: z.array(z.string()).optional(),
    // Query values are strings. The type argument makes the caller pass a number.
    limit: z.coerce.number<number>().pipe(z.int32().min(1).max(100)).optional(),
  }),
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
  body: z.object({
    title: text(3, 100),
    status,
    tags: z.array(z.string().min(1)).max(5),
    note: text(0, 500).nullish(),
  }),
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
    return post;
  },
});
