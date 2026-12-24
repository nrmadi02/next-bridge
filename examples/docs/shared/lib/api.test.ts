import { createClient } from "next-go-bridge/client";
import { expect, test, vi } from "vitest";
import { manifest } from "../.next-bridge/generated/manifest.client";
import { validators } from "../.next-bridge/generated/manifest.validators";

// The browser client needs `globalThis.location`, which Node.js does not have.
vi.stubGlobal("location", new URL("http://test.local"));

test("a locked post", async () => {
  const requests: string[] = [];
  const api = createClient(manifest, {
    validators,
    fetch: async (request) => {
      requests.push(`${request.method} ${request.url}`);
      const error = { code: "POST_LOCKED", message: "The post is locked", data: { lockedBy: "Ann" } };
      return Response.json(error, { status: 423 });
    },
  });

  const result = await api.posts.update.safe({ id: "1", body: { title: "New title" } });
  expect(result).toMatchObject({ ok: false, error: { code: "POST_LOCKED", data: { lockedBy: "Ann" } } });
  expect(requests).toEqual(["PATCH http://test.local/api/posts/1"]);
});
