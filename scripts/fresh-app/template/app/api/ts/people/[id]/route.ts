import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

export const GET = defineHandler({
  params: z.object({ id: z.string().min(2) }),
  handler: function getById({ params }) {
    return { id: params.id, name: "TypeScript" };
  },
});
