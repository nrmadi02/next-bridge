import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

const items = [{ id: "1", tags: ["go", "web"] }, { id: "2", tags: ["web"] }];

// #region list
export const GET = defineHandler({
  query: z.object({
    tags: z.array(z.string()).optional(),
    // Query values arrive as strings. `<number>` makes the caller pass a number.
    limit: z.coerce.number<number>().int().min(1).max(50).optional(),
  }),
  arrays: ["tags"],
  handler: async function list({ query: { tags = [], limit } }) {
    const found = items.filter((item) => tags.every((tag) => item.tags.includes(tag)));
    return { items: found.slice(0, limit) };
  },
});
// #endregion

// #region create
export const POST = defineHandler({
  body: z.object({
    title: z.string().min(3).max(100),
    status: z.enum(["draft", "published"]),
    tags: z.array(z.string().min(1)).max(5),
    note: z.string().max(500).nullish(),
  }),
  handler: async function create({ body, res }) {
    const { title, status, note = null } = body;
    const post = { id: "43", title, status, note, createdAt: new Date() };

    res.status(201);
    res.headers.set("Location", `/posts/${post.id}`);
    return post;
  },
});
// #endregion
