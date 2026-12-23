import { z } from "zod";

export const createBody = z
  .object({ startsOn: z.iso.date(), endsOn: z.iso.date() })
  .refine((body) => body.endsOn >= body.startsOn, "the event ends before it starts");
