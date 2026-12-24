import { readFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, request as sendRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { type BrowserContext, expect, type Page, type Route, test } from "@playwright/test";

// The recipe of docs/guide/refresh-tokens.md. scripts/test.mjs makes the lifetimes shorter.
const ACCESS_SECONDS = 3;
const GRACE_SECONDS = 3;

const ALL = "ann annfirst ann annsecond ann";
const FAILED = "UNAUTHORIZED UNAUTHORIZED UNAUTHORIZED UNAUTHORIZED UNAUTHORIZED";

async function logIn(page: Page) {
  await page.goto("/account/login");
  await expect(async () => {
    // On a busy machine, the page can change only after the previous attempt has given up.
    if (new URL(page.url()).pathname !== "/account") {
      await page.getByLabel("Name").fill("ann", { timeout: 500 });
      await page.getByLabel("Password").fill("example-ann", { timeout: 500 });
      await page.getByRole("button", { name: "Log in" }).click({ timeout: 500 });
    }
    await page.waitForURL("**/account", { timeout: 1_000 });
  }).toPass();
  await expect(page.getByRole("heading")).toHaveText("ann");
}

const tokenOf = async (context: BrowserContext, name: "access_token" | "refresh_token") =>
  (await context.cookies()).find((cookie) => cookie.name === name)?.value;

/** The browser deletes the cookie when the access token ends. */
async function waitUntilExpired(context: BrowserContext) {
  await expect.poll(() => tokenOf(context, "access_token"), { timeout: (ACCESS_SECONDS + 2) * 1000 }).toBeUndefined();
}

/** Records the requests to /api, such as "PUT /api/auth 204". */
function record(page: Page) {
  const requests: string[] = [];
  page.on("response", (response) => {
    const { pathname } = new URL(response.url());
    if (pathname.startsWith("/api/")) requests.push(`${response.request().method()} ${pathname} ${response.status()}`);
  });
  return requests;
}

const renewals = (requests: string[]) => requests.filter((request) => request.startsWith("PUT /api/auth"));
const call = (page: Page) => page.getByRole("button", { name: "Call" }).click();
const results = (page: Page) => page.getByTestId("results");

test("the tokens are not visible to JavaScript", async ({ page, context }) => {
  await logIn(page);
  const cookies = await context.cookies();
  expect(cookies.map(({ name }) => name).sort()).toEqual(["access_token", "refresh_token"]);
  for (const cookie of cookies) expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  expect(await page.evaluate(() => document.cookie)).toBe("");
  const renewed = await page.request.put("/api/auth");
  expect([renewed.status(), await renewed.text()]).toEqual([204, ""]);
});

test("five calls at the same time renew the tokens once", async ({ page, context }) => {
  await logIn(page);
  await waitUntilExpired(context);
  const requests = record(page);
  await call(page);
  await expect(results(page)).toHaveText(ALL);
  expect(renewals(requests)).toEqual(["PUT /api/auth 204"]);
  expect(requests.filter((request) => request.endsWith(" 401"))).toHaveLength(5);
  expect(requests).toHaveLength(11);
});

test("a call that fails after the renewal does not renew the tokens again", async ({ page, context }) => {
  await logIn(page);
  await waitUntilExpired(context);
  const requests = record(page);
  // Holds back the 401 of one call until the tokens are new.
  const renewed = page.waitForResponse((response) => response.request().method() === "PUT");
  let held = false;
  await page.route("**/api/account", async (route) => {
    if (held) return route.continue();
    held = true;
    const response = await route.fetch();
    expect(response.status()).toBe(401);
    await renewed;
    await page.waitForTimeout(300);
    await route.fulfill({ response });
  });
  await call(page);
  await expect(results(page)).toHaveText(ALL);
  expect(renewals(requests)).toEqual(["PUT /api/auth 204"]);
});

test("two tabs that renew the same token at the same time stay logged in", async ({ page, context }) => {
  await logIn(page);
  const second = await context.newPage();
  await second.goto("/account");
  for (let round = 0; round < 2; round++) {
    await waitUntilExpired(context);
    // Both requests have left before the first one is answered.
    const waiting: (() => void)[] = [];
    const both = async (route: Route) => {
      const cookie = (await route.request().allHeaders()).cookie;
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (waiting.length === 2) for (const go of waiting) go();
      });
      await route.continue({ headers: { ...route.request().headers(), cookie } });
    };
    await context.route("**/api/auth", both);
    const requests = [record(page), record(second)];
    await Promise.all([call(page), call(second)]);
    for (const tab of [page, second]) await expect(results(tab)).toHaveText(ALL);
    expect(requests.map(renewals)).toEqual([["PUT /api/auth 204"], ["PUT /api/auth 204"]]);
    await context.unroute("**/api/auth", both);
    await page.waitForTimeout(GRACE_SECONDS * 1000 + 200);
  }
  await page.reload();
  await expect(page.getByRole("heading")).toHaveText("ann");
});

test("pages with a Server Component appear at once, also five at the same time", async ({ page, context }) => {
  await logIn(page);
  await waitUntilExpired(context);
  const old = await tokenOf(context, "refresh_token");
  const tabs = await Promise.all(Array.from({ length: 5 }, () => context.newPage()));
  await Promise.all(tabs.map((tab) => tab.goto("/account")));
  for (const tab of tabs) {
    await expect(tab.getByRole("heading")).toHaveText("ann");
    expect(new URL(tab.url()).pathname).toBe("/account");
  }
  expect(await tokenOf(context, "refresh_token")).not.toBe(old);
  for (const cookie of await context.cookies()) {
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  }
  // The tokens that the browser has now work too, after the grace period.
  await page.waitForTimeout(GRACE_SECONDS * 1000 + 200);
  await waitUntilExpired(context);
  await page.reload();
  await expect(page.getByRole("heading")).toHaveText("ann");
});

test("a refresh token that is used again after the grace period ends the login", async ({ page, context, request }) => {
  await logIn(page);
  const stolen = await tokenOf(context, "refresh_token");
  const renew = async (token?: string) =>
    (await request.put("/api/auth", { headers: { Cookie: `refresh_token=${token}` } })).status();
  expect((await page.request.put("/api/auth")).status()).toBe(204);
  await page.waitForTimeout(GRACE_SECONDS * 1000 + 200);
  expect((await page.request.put("/api/auth")).status()).toBe(204); // the user goes on

  expect(await renew(stolen)).toBe(401);
  const access = await tokenOf(context, "access_token");
  expect((await request.get("/api/account", { headers: { Cookie: `access_token=${access}` } })).status()).toBe(401);
  expect(await renew(await tokenOf(context, "refresh_token"))).toBe(401);

  // The page tries once for these calls, and gives up.
  const requests = record(page);
  await call(page);
  await expect(results(page)).toHaveText(FAILED);
  const count = requests.length;
  expect(renewals(requests).length).toBeGreaterThan(0);
  expect(renewals(requests).length).toBeLessThanOrEqual(5);
  await page.waitForTimeout(500);
  expect(requests).toHaveLength(count);
  await page.goto("/account");
  await page.waitForURL("**/account/login");
});

test("a wrong password does not renew the tokens", async ({ page, context }) => {
  await logIn(page);
  await page.goto("/account/login");
  await waitUntilExpired(context);
  const requests = record(page);
  await expect(async () => {
    await page.getByLabel("Name").fill("ann");
    await page.getByLabel("Password").fill("wrong");
    await page.getByRole("button", { name: "Log in" }).click();
    await expect(page.getByText("UNAUTHORIZED")).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await page.waitForTimeout(500);
  expect(new Set(requests)).toEqual(new Set(["POST /api/auth 401"]));
  expect(requests).toHaveLength(1);
});

test("a logout ends the login on the server too", async ({ page, context, request }) => {
  await logIn(page);
  const Cookie = `access_token=${await tokenOf(context, "access_token")}; refresh_token=${await tokenOf(context, "refresh_token")}`;
  expect((await request.get("/api/account", { headers: { Cookie } })).status()).toBe(200);
  await expect(async () => {
    await page.getByRole("button", { name: "Log out" }).click({ timeout: 500 });
    await page.waitForURL("**/account/login", { timeout: 1_000 });
  }).toPass();
  expect(await context.cookies()).toEqual([]);
  expect((await request.get("/api/account", { headers: { Cookie } })).status()).toBe(401);
  expect((await request.put("/api/auth", { headers: { Cookie } })).status()).toBe(401);
  await page.goto("/account");
  await page.waitForURL("**/account/login");
});

test("a link to a download works after the access token has ended", async ({ page, context }) => {
  await logIn(page);
  await waitUntilExpired(context);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download" }).click()]);
  expect(download.suggestedFilename()).toBe("export.txt");
  expect(await readFile(await download.path(), "utf8")).toBe("data of ann");
});

test("a page that renews the tokens is not cached, and a wrong Host header does not get them", async ({ page, context }) => {
  await logIn(page);
  await waitUntilExpired(context);
  const received: string[] = [];
  const other = createServer((request, response) => {
    received.push(`${request.method} ${request.url} ${request.headers.cookie}`);
    response.end();
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => other.once("listening", resolve));
  const host = `127.0.0.1:${(other.address() as AddressInfo).port}`;
  const Cookie = `refresh_token=${await tokenOf(context, "refresh_token")}`;
  // Without new tokens, a cache may store /account/login, because it is a static page.
  for (const path of ["/account", "/account/login"]) {
    const headers = await new Promise<IncomingHttpHeaders>((resolve, reject) => {
      sendRequest(process.env.DOCS_URL + path, { headers: { Host: host, "X-Forwarded-Host": host, Cookie } }, (response) => {
        response.resume();
        response.once("end", () => resolve(response.headers));
      })
        .once("error", reject)
        .end();
    });
    expect(headers["set-cookie"]?.filter((cookie) => /^(access|refresh)_token=\w/.test(cookie))).toHaveLength(2);
    expect(headers["cache-control"]).toBe("private, no-store");
  }
  other.close();
  expect(received).toEqual([]);
});
