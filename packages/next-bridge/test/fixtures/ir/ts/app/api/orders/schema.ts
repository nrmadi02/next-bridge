import { z } from "zod";

export default z.object({
  items: z.array(z.object({ sku: z.string().min(1), quantity: z.number().int().min(1).max(99) })).min(1),
  shipping: z.object({
    line: z.string().min(1),
    country: z.enum(["ID", "SG"]),
    geo: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).nullish(),
  }),
  coupon: z.string().length(8).nullish(),
  note: z.string().max(500).optional(),
  labels: z.record(z.string(), z.string()).optional(),
});
