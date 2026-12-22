import { z } from "zod";

export const stock = {
  reserve: z.object({ quantity: z.number().int().min(1) }),
};
