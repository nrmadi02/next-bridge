import { z } from "zod";

export const readParams = z.object({ path: z.array(z.string()).optional() });
export const readQuery = z.object({ tags: z.array(z.string()).optional() });
