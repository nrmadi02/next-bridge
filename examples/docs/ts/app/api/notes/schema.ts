import { z } from "zod";

export const createBody = z.object({ text: z.string().min(1).max(200) });
