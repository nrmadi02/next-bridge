import { z } from "zod";

export const postParams = z.object({ id: z.string() });
export const updateBody = z.object({ title: z.string() });
