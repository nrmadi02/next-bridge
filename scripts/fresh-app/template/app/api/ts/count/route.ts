import { defineError, defineStream } from "next-go-bridge/server";
import { z } from "zod";

const ErrTooFar = defineError("TOO_FAR", 409);

export const GET = defineStream({
  query: z.object({ to: z.coerce.number<number>().int() }),
  errors: [ErrTooFar],
  handler: async function* count({ query }) {
    for (let value = 0; value < query.to; value++) {
      if (value === 3) throw ErrTooFar.new("Too far");
      yield { value };
    }
  },
});
