// #region update
import { z } from "zod";
// #endregion

// #region create
export const createBody = z
  .object({
    name: z.string().min(3).max(60),
    code: z.string().startsWith("P-"),
    price: z.number().int().min(1),
    stock: z.number().int().min(0).nullish(),
    status: z.enum(["draft", "published"]),
    tags: z.array(z.string().min(2)).max(3),
  })
  .refine((body) => body.status === "draft" || body.stock != null, "a published product needs a stock");
// #endregion

// #region update
export const updateBody = z.object({
  name: z.string().min(3).max(60),
  price: z.number().int().min(1),
});
// #endregion
