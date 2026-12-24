import { NextRequest } from "next/server";
import { afterEach, expect, test, vi } from "vitest";
import { config as appConfig } from "../proxy";
import { config, proxy } from "./proxy.tokens";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test("proxy.ts of the app has the pages of this file", () => {
  expect(appConfig.matcher).toEqual(["/notes", ...config.matcher]);
});

/** Runs the proxy for a page, and returns its response and the requests that it sent. */
async function run(cookie: string, answer: () => Response, basePath = "") {
  const requests: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    return answer();
  });
  const headers = { Host: "evil.example.com", "X-Forwarded-Host": "evil.example.com", Cookie: cookie };
  const request = new NextRequest(`https://evil.example.com${basePath}/account`, { headers, nextConfig: { basePath } });
  return { response: await proxy(request), requests };
}

const renewed = () => {
  const headers = new Headers();
  headers.append("Set-Cookie", "access_token=a2; Path=/; Max-Age=900; HttpOnly; Secure; SameSite=Lax");
  headers.append("Set-Cookie", "refresh_token=r2; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax");
  return new Response(null, { status: 204, headers });
};

test("the refresh token only goes to the address of the app", async () => {
  vi.stubEnv("NEXT_BRIDGE_URL", "");
  vi.stubEnv("PORT", "4000");
  const { requests } = await run("other=1; refresh_token=r1", renewed);
  expect(requests).toEqual([
    { url: "http://127.0.0.1:4000/api/auth", init: expect.objectContaining({ method: "PUT", headers: { Cookie: "refresh_token=r1" } }) },
  ]);
  expect((await run("refresh_token=r1", renewed, "/docs")).requests[0]!.url).toBe("http://127.0.0.1:4000/docs/api/auth");
  vi.stubEnv("NEXT_BRIDGE_URL", "http://internal:3000/");
  expect((await run("refresh_token=r1", renewed, "/docs")).requests[0]!.url).toBe("http://internal:3000/docs/api/auth");
});

test("the cookies keep their attributes, and no cache stores them", async () => {
  const { response } = await run("refresh_token=r1", renewed);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const cookies = response.headers.getSetCookie();
  expect(cookies).toHaveLength(2);
  for (const [index, start, age] of [[0, "access_token=a2;", 900], [1, "refresh_token=r2;", 2592000]] as const) {
    expect(cookies[index]).toContain(start);
    for (const part of ["Path=/", `Max-Age=${age}`, "HttpOnly", "Secure", "SameSite=lax"]) expect(cookies[index]).toContain(part);
  }
});

test("the page renders without new tokens if there is nothing to renew, or if it fails", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const cookie of ["", "other=1", "access_token=a1; refresh_token=r1"]) {
    expect((await run(cookie, renewed)).requests).toEqual([]);
  }
  const broken = () => {
    throw new TypeError("fetch failed");
  };
  for (const answer of [() => new Response("{}", { status: 401 }), broken]) {
    const { response, requests } = await run("refresh_token=r1", answer);
    expect([response.status, response.headers.getSetCookie(), requests.length]).toEqual([200, [], 1]);
  }
});
