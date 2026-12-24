import { NextRequest } from "next/server";
import { expect, test } from "vitest";
import { addNote } from "@/lib/notes";
import { newSession } from "@/lib/sessions";
import { DELETE } from "./route";

async function send(id: string, headers: HeadersInit = {}) {
  const request = new NextRequest(`http://test.local/api/notes/${id}`, { method: "DELETE", headers });
  const response = await DELETE(request, { params: Promise.resolve({ id }) });
  return response.status;
}

test("only a user with a session can remove a note", async () => {
  const note = addNote("ann", "Hello");
  expect(await send(note.id)).toBe(401);

  const session = await newSession({ name: "ann", role: "member" });
  expect(await send(note.id, { Cookie: `session=${session}` })).toBe(204);
});
