import { NextRequest } from "next/server";
import { expect, test, vi } from "vitest";
import { GET } from "./route";

// #region mock
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {}, // only works in a request of Next.js
}));
// #endregion

test("answers", async () => {
  const response = await GET(new NextRequest("http://test.local/api/health"), { params: Promise.resolve({}) });
  expect(response.status).toBe(200);
});
