import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

test("a Client Component calls a route", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Load" }).click();
  await expect(page.getByRole("button")).toHaveText("Post 42");
});

test("a Server Component calls a route", async ({ page }) => {
  await page.goto("/posts");
  await expect(page.getByRole("heading")).toHaveText("Post 42");
});

test("a Server Component caches a call", async ({ page }) => {
  await page.goto("/health");
  const first = await page.getByText("Checked at 2").textContent();
  await page.reload();
  await expect(page.getByText("Checked at 2")).toHaveText(first!);
});

/** Logs in as a user of the example. Each test uses its own notes, because the server keeps them. */
async function logIn(page: Page, user = "ann") {
  const response = await page.request.post("/api/session", { data: { user, password: `example-${user}` } });
  expect(response.status()).toBe(204);
}

/** Notes of a user are shared between tests, so their texts are unique. */
const unique = (text: string) => `${text} ${randomUUID().slice(0, 8)}`;

async function addNote(page: Page, text: string): Promise<string> {
  const response = await page.request.post("/api/notes", { data: { text } });
  expect(response.status()).toBe(200);
  return (await response.json()).id;
}

test("a Server Action logs in, and the page reads the cookie", async ({ page, context }) => {
  await page.goto("/login");
  await expect(page.getByText("UNAUTHORIZED")).toBeVisible();
  await page.getByLabel("Name").fill("ann");
  await page.getByLabel("Password").fill("example-ann");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByText("ann")).toBeVisible();
  const [cookie] = await context.cookies();
  expect(cookie).toMatchObject({ name: "session", httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
});

test("only the owner of a note and an admin can use it", async ({ page, request }) => {
  const id = "unknown";
  for (const response of [
    await request.get("/api/notes"),
    await request.get("/api/notes", { headers: { Cookie: "session=wrong" } }),
    await request.get("/api/notes", { headers: { Cookie: "session=" } }),
    await request.post("/api/notes", { data: { text: "Hello" } }),
    await request.delete(`/api/notes/${id}`),
    await request.get("/api/session"),
    await request.post("/api/session", { data: { user: "ann", password: "wrong" } }),
    await request.post("/api/session", { data: { user: "nobody", password: "example-nobody" } }),
  ]) {
    expect(response.status(), response.url()).toBe(401);
    expect((await response.json()).code).toBe("UNAUTHORIZED");
  }

  await logIn(page);
  const text = unique("private");
  const [first, second] = [await addNote(page, text), await addNote(page, text)];
  await logIn(page, "bob");
  expect(JSON.stringify(await (await page.request.get("/api/notes")).json())).not.toContain(text);
  const forbidden = await page.request.delete(`/api/notes/${first}`);
  expect([forbidden.status(), (await forbidden.json()).code]).toEqual([403, "FORBIDDEN"]);
  expect((await page.request.delete(`/api/notes/${id}`)).status()).toBe(404);
  await logIn(page, "eve");
  expect((await page.request.delete(`/api/notes/${first}`)).status()).toBe(204);
  await logIn(page);
  expect((await page.request.delete(`/api/notes/${second}`)).status()).toBe(204);
});

test("a guard runs before the input is checked", async ({ page, request }) => {
  const wrong = { data: { text: "" } };
  expect((await request.post("/api/notes", wrong)).status()).toBe(401);
  expect((await request.get(`/api/notes?search=${"x".repeat(200)}`)).status()).toBe(401);
  expect((await request.delete(`/api/notes/${"x".repeat(200)}`)).status()).toBe(401);
  // Also for a caller from another site, which is rejected first.
  expect((await request.post("/api/notes", { ...wrong, headers: { Origin: "https://other.example.com" } })).status()).toBe(403);
  await logIn(page);
  expect((await page.request.post("/api/notes", wrong)).status()).toBe(400);
});

test("only an admin sees the notes of all users", async ({ page, request }) => {
  const get = async (from = page.request) => {
    const response = await from.get("/api/admin/notes");
    return [response.status(), await response.text()] as const;
  };
  expect((await get(request))[0]).toBe(401);
  await logIn(page);
  const text = unique("for the admin");
  await addNote(page, text);
  expect((await get())[0]).toBe(403);
  await logIn(page, "eve");
  expect(await get()).toEqual([200, expect.stringContaining(text)]);
});

test("a guard renews the session cookie", async ({ page, context }) => {
  await logIn(page);
  const [first] = await context.cookies();
  await page.waitForTimeout(1_500);
  await page.request.get("/api/notes");
  expect((await context.cookies())[0]).toEqual(first);
  await page.request.post("/api/notes", { data: { text: "" } }); // fails, so the cookie is not sent
  expect((await context.cookies())[0]).toEqual(first);
  await addNote(page, "Hello");
  const [second] = await context.cookies();
  expect(second).toMatchObject({ value: first.value, httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  expect(second.expires).toBeGreaterThan(first.expires + 1);
});

test("instrumentation.ts sends internal errors to another service", async ({ request }) => {
  test.skip(process.env.DOCS_RUNTIME !== "ts", "errorlog_test.go tests the same for Go");
  const [bug, wrongInput] = [randomUUID(), randomUUID()];
  expect((await request.post("/api/crash", { data: { message: bug } })).status()).toBe(500);
  expect((await request.post("/api/crash", { data: { text: wrongInput } })).status()).toBe(400);
  const log = () => readFile(join(tmpdir(), "next-bridge-docs-errors.log"), "utf8").catch(() => "");
  await expect.poll(log).toContain(JSON.stringify({ error: `Error: ${bug}`, method: "POST", path: "/api/crash" }));
  expect((await log()).split(bug)).toHaveLength(2); // once
  expect(await log()).not.toContain(wrongInput);
});

test("after a logout, the old session ID does not work", async ({ page, context, request }) => {
  await logIn(page);
  const [{ value }] = await context.cookies();
  const useSession = async () => (await request.get("/api/session", { headers: { Cookie: `session=${value}` } })).status();
  expect(await useSession()).toBe(200);
  expect((await page.request.delete("/api/session")).status()).toBe(204);
  expect(await context.cookies()).toEqual([]);
  expect(await useSession()).toBe(401);
});

test("proxy.ts only looks if there is a cookie, and the page checks the session", async ({ page, request, context }) => {
  // proxy.ts answers with a redirect.
  const redirected = await request.get("/notes", { maxRedirects: 0 });
  expect([redirected.status(), redirected.headers().location]).toEqual([307, expect.stringMatching(/\/login$/)]);
  // It lets a wrong cookie pass, and the handler does not.
  await context.addCookies([{ name: "session", value: "wrong", url: process.env.DOCS_URL! }]);
  expect((await context.request.get("/notes", { maxRedirects: 0 })).status()).toBe(200);
  await page.goto("/notes");
  await page.waitForURL("**/login");

  await logIn(page);
  const text = unique("on the page");
  await addNote(page, text);
  await page.goto("/notes");
  await expect(page.getByText(text)).toBeVisible();
});

test("a route reads and sets a cookie", async ({ request }) => {
  const isDark = async () => (await (await request.get("/api/theme")).json()).dark;
  expect(await isDark()).toBe(false);
  expect((await request.put("/api/theme", { data: { dark: true } })).status()).toBe(204);
  expect(await isDark()).toBe(true);
});

for (const path of ["/react-query", "/swr"]) {
  test(`${path} uses the prefetched list, and loads it again after a change`, async ({ page }) => {
    await logIn(page);
    const [first, second] = [unique("first"), unique("second")];
    await addNote(page, first);
    const requests: string[] = [];
    page.on("request", (request) => {
      const { pathname, search } = new URL(request.url());
      if (pathname.startsWith("/api/")) requests.push(`${request.method()} ${pathname.replace(/^(\/api\/notes\/).+/, "$1id")}${search}`);
    });

    const response = await page.goto(path);
    expect(await response!.text()).toContain(first);
    // A wrong input: the browser may send it, but it is not repeated.
    await expect(async () => {
      await page.getByRole("button", { name: "Add" }).click();
      await expect(page.getByText("Write 1 to 200 characters")).toBeVisible({ timeout: 500 });
    }).toPass();
    expect(requests).toEqual([]);

    // Another search is another key.
    await page.getByLabel("Search").fill("s");
    await expect.poll(() => requests).toEqual(["GET /api/notes?search=s"]);
    await expect(page.getByText(first)).toBeVisible();
    requests.length = 0;

    await page.getByLabel("Text").fill(second);
    await page.getByRole("button", { name: "Add" }).click();
    await expect(page.getByText(second)).toBeVisible();
    expect(requests).toEqual(["POST /api/notes", "GET /api/notes?search=s"]);

    // The list without a search was loaded before the change, so it is loaded again.
    await page.getByLabel("Search").fill("");
    await expect(page.getByText(second)).toBeVisible();

    requests.length = 0;
    await page.getByRole("listitem").filter({ hasText: second }).getByRole("button", { name: "Delete" }).click();
    await expect(page.getByText(second)).toBeHidden();
    expect(requests).toEqual(["DELETE /api/notes/id", "GET /api/notes"]);
  });
}

test("the examples have the results that the docs describe", async ({ page }) => {
  await page.goto("/examples");
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByTestId("results")).not.toBeEmpty();
  const results = JSON.parse((await page.getByTestId("results").textContent())!);
  // The browser does not check `Validate` of Go, or a schema that is inside route.ts.
  const { "validation.check": check, "validation.issuesOfEvent": issuesOfEvent } = results;
  expect([
    { check: ["valid", "invalid"], issuesOfEvent: [] }, // Go
    { check: ["valid", "valid"], issuesOfEvent: ["body"] }, // TypeScript
  ]).toContainEqual({ check, issuesOfEvent });
  delete results["validation.check"];
  delete results["validation.issuesOfEvent"];
  const [issue] = results["errors.dates"];
  expect(["", "body"]).toContain(issue.path); // Go and TypeScript differ here
  expect(results).toEqual({
    typedCall: { id: "42", title: "Post 42" },
    input: ["a/b", "c d"],
    shortForm: { id: "42", title: "Post 42" },
    options: "AbortError",
    safe: true,
    withMeta: { status: 201, location: "/posts/43", postStatus: "draft", note: null, createdAt: "string" },
    url: "/api/posts?tags=go&tags=web&limit=10",
    "errors.safe": ["Saved: Hello", "Locked by Ann", "body.title"],
    "errors.caught": "Ann",
    "errors.anyCode": ["Saved: Hello", "Locked by Ann", "The post was not saved"],
    "errors.otherOperation": ["posts.update", true, false, true],
    "errors.dates": [{ path: issue.path, message: "the event ends before it starts" }],
    "errors.withoutData": ["REPORTS_BUSY", 503, "no data"],
    "files.roundTrip": {
      name: "contract.pdf",
      size: 5,
      attachments: 1,
      content: "hello",
      filename: "Résumé.pdf",
      contentType: "application/pdf",
    },
    "files.missing": ["NOT_FOUND", 404],
    "files.tooLarge": "PAYLOAD_TOO_LARGE",
    "keys.keys": [
      ["posts.list", { tags: ["go"], limit: 10 }],
      ["posts.getById", { id: "42" }],
      ["posts.list"],
      ["posts.getById", { id: "42" }],
      ["posts.update"],
    ],
    "keys.cached": "Post 42",
    "keys.attempts": [4, 1],
    "streams.read": "Tell me a story ",
    "streams.leave": "Tell",
    "streams.before": { words: [], end: "filtered: secret", status: 422 },
    "streams.after": { words: ["this", "is"], end: "filtered: secret", status: 200 },
    "streams.invalid": "VALIDATION_ERROR",
    "streams.again": "TypeError",
    "validation.emptyNumbers": [[["body", "price"]], [["limit"]]],
  });
});

test("a component has props with the types of a route", async ({ page }) => {
  await page.goto("/posts/edit");
  const title = page.getByRole("textbox", { name: "Title" });
  await expect(title).toHaveValue("Post 1");
  await expect(async () => {
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Locked by Ann")).toBeVisible({ timeout: 500 });
  }).toPass();
  await title.fill("x");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("The post was not saved")).toBeVisible();
});

test("the fetch option adds a header, and handles a 401", async ({ page }) => {
  await page.goto("/custom-fetch");
  const sent = page.waitForRequest("**/api/notes");
  await expect(async () => {
    await page.getByRole("button", { name: "Save" }).click({ timeout: 500 });
    await page.waitForURL("**/login", { timeout: 1_000 });
  }).toPass();
  expect((await sent).headers()["x-csrf-token"]).toBe("example");
});

test("the chat component streams, stops, and cleans up", async ({ page }) => {
  await page.goto("/chat");
  const status = page.getByTestId("status");
  const answer = page.getByTestId("answer");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(status).toHaveText("done");
  await expect(answer).toHaveText("Tell me a story");

  const prompt = page.getByRole("textbox", { name: "Prompt" });
  await prompt.fill("this is secret");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(status).toHaveText("filtered: secret");

  await prompt.fill("word ".repeat(200));
  await page.getByRole("button", { name: "Send" }).click();
  await expect(answer).toContainText("word");
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(status).toHaveText("stopped");

  // Leaving the page ends the request, although the stream would run for 20 seconds.
  await page.getByRole("button", { name: "Send" }).click();
  await expect(answer).toContainText("word");
  const ended = page.waitForEvent("requestfailed", { predicate: (request) => request.url().endsWith("/api/chat"), timeout: 5_000 });
  await page.getByRole("button", { name: "Close" }).click();
  await ended;
});

test("a form uploads a file, and a link downloads it", async ({ page }) => {
  await page.goto("/documents");
  await page.getByLabel("File").setInputFiles({ name: "contract.pdf", mimeType: "application/pdf", buffer: Buffer.from("content") });
  await page.getByRole("button", { name: "Upload" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download" }).click()]);
  expect(download.suggestedFilename()).toBe("Résumé.pdf");
  expect(await readFile(await download.path(), "utf8")).toBe("content");
});

test("the options of a route limit the body and trust an origin", async ({ request }) => {
  const post = (data: object, origin: string) => request.post("/api/reports", { data, headers: { Origin: origin } });
  expect((await post({ name: "a" }, "https://admin.example.com")).status()).toBe(200);
  expect((await post({ name: "a" }, "https://other.example.com")).status()).toBe(403);
  expect((await post({ name: "a".repeat(70_000) }, "https://admin.example.com")).status()).toBe(413);
});
