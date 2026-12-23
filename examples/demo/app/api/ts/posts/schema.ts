import { z } from "zod";
import { text } from "@/lib/schemas";

// In a file of their own, so the browser can check them too. It must not import server code.

const status = z.enum(["draft", "published"]);

export const listQuery = z.object({
  status: status.optional(),
  tags: z.array(z.string()).optional(),
  // Query values are strings. The type argument makes the caller pass a number.
  limit: z.coerce.number<number>().pipe(z.int32().min(1).max(100)).optional(),
});

export const createBody = z.object({
  title: text(3, 100),
  status,
  tags: z.array(z.string().min(1, "must not be empty")).max(5, "a post has at most 5 tags"),
  note: text(0, 500).nullish(),
});
