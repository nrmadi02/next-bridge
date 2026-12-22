import { defineStream } from "next-go-bridge/server";

export const GET = defineStream({
  /**
   * Always sends the same chunks and reads nothing from the request. With `cacheComponents`, Next.js would
   * prerender it if the SDK did not prevent that.
   */
  handler: async function* count() {
    for (let index = 0; index < 3; index++) yield { index };
  },
});
