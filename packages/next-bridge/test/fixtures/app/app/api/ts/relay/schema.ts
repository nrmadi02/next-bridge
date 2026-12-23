import { z } from "zod";

export const relay = { "send-body": z.object({ id: z.string() }) };
