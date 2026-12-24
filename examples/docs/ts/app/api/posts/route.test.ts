import { NextRequest } from "next/server";
import { expect, test } from "vitest";
import { POST } from "./route";

function send(body: object) {
  const request = new NextRequest("http://test.local/api/posts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return POST(request, { params: Promise.resolve({}) });
}

test("creates a post", async () => {
  const response = await send({ title: "Hello", status: "draft", tags: [] });
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ title: "Hello", status: "draft" });
});

test("rejects an unknown status", async () => {
  const response = await send({ title: "Hello", status: "deleted", tags: [] });
  expect(response.status).toBe(400);
  expect((await response.json()).data.issues).toMatchObject([{ path: "body.status" }]);
});
