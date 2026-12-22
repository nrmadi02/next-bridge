import { z } from "zod";

export const listQuery = z.object({
  tags: z.array(z.string().min(1)).max(5).optional(),
  sort: z.enum(["newest", "oldest"]),
  page: z.coerce.number().int().min(1).optional(),
});
