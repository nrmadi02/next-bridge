import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";
import type { Post } from "@/lib/blog";

export const GET = defineHandler({
  params: z.object({ id: z.uuid() }),
  handler: async function getById({ params }): Promise<Post> {
    return { id: params.id, title: "", status: "draft", author: null, tags: [], createdAt: new Date() };
  },
});
