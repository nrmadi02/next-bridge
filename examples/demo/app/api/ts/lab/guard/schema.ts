import { z } from "zod";

// In a file of its own, so the browser can check it too.
export const saveBody = z.object({ text: z.string().min(1) });
