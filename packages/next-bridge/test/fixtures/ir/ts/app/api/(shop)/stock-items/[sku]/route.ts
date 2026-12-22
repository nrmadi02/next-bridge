import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";
import { ErrInsufficientStock, ErrLocked } from "@/lib/errors";
import { stock as schemas } from "@/lib/schemas";

export const PATCH = defineHandler({
  params: z.object({ sku: z.string() }),
  body: schemas.reserve,
  errors: [ErrInsufficientStock, ErrLocked],
  handler: async function reserve({ params }) {
    throw ErrInsufficientStock.new({ available: 2 }, "Not enough stock");
    return { sku: params.sku, available: 2 };
  },
});
