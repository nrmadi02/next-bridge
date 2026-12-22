import { z } from "zod";

export const stock = {
  reserve: z.object({ quantity: z.number().int().min(1) }),
};

export const chatBody = z.object({ prompt: z.string().min(1) });
