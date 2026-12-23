import { z } from "zod";
import { text, uuid } from "@/lib/schemas";

export const postParams = z.object({ id: uuid });

export const updateBody = z.object({
  title: text(3, 100),
  note: text(0, 500).nullish(),
  version: z.int32(),
});
