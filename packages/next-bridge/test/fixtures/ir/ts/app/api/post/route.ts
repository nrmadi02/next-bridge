import { defineHandler } from "next-go-bridge/server";
import type { Post } from "@/lib/blog";
import * as schemas from "./schema";

async function list(): Promise<{ items: Post[]; total: number; nextPage: number | null }> {
  return { items: [], total: 0, nextPage: null };
}

export const GET = defineHandler({
  query: schemas.listQuery,
  arrays: ["tags"],
  handler: list,
});
