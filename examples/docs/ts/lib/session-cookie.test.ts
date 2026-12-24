import { NextRequest } from "next/server";
import { defineHandler } from "next-go-bridge/server";
import { afterEach, expect, test, vi } from "vitest";
import { requireUser } from "./auth";
import { keepSession } from "./session-cookie";
import { newSession, sessionLifetime } from "./sessions";

afterEach(() => void vi.useRealTimers());

test("keepSession starts the lifetime of the session again", async () => {
  vi.useFakeTimers();
  const id = await newSession({ name: "ann", role: "member" });
  const send = async (before: typeof requireUser) => {
    const route = defineHandler({ before, handler: async function test() {} });
    const request = new NextRequest("http://test.local/api/x", { headers: { Cookie: `session=${id}` } });
    const { status, headers } = await route(request, { params: Promise.resolve({}) });
    return [status, headers.getSetCookie().length];
  };
  const hour = 60 * 60 * 1000;

  vi.advanceTimersByTime(sessionLifetime * 1000 - hour);
  expect(await send(keepSession)).toEqual([204, 1]);
  vi.advanceTimersByTime(sessionLifetime * 1000 - hour);
  expect(await send(requireUser)).toEqual([204, 0]);
  vi.advanceTimersByTime(2 * hour);
  expect(await send(keepSession)).toEqual([401, 0]);
});
