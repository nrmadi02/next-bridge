import { z } from "zod";

export const params = z.object({ id: z.string().max(20) });
export const query = z.object({ limit: z.coerce.number<number>().int().min(1).max(100) });
export const body = z.object({
  title: z.string().min(3).max(100),
  email: z.email(),
  count: z.number().int().min(1).max(1000),
  tags: z.array(z.string().min(1).max(20)).max(10),
});
