import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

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

test("a Server Action logs in, and the page reads the cookie", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByText("UNAUTHORIZED")).toBeVisible();
  await page.getByRole("textbox").fill("ann");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByText("ann")).toBeVisible();
});

test("a call without HTTP checks the session, and shares it with HTTP", async ({ page }) => {
  test.skip(process.env.DOCS_RUNTIME !== "ts", "Only route.ts files are called without HTTP");
  await page.goto("/account");
  await expect(page.getByText("UNAUTHORIZED")).toBeVisible();
  expect((await page.request.post("/api/account", { data: { user: "ann" } })).status()).toBe(204);
  await page.reload();
  await expect(page.getByText("ann")).toBeVisible();
});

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
    withMeta: { status: 201, location: "/posts/43", note: null, createdAt: "string" },
    url: "/api/posts?tags=go&tags=web&limit=10",
    "errors.safe": ["Saved: Hello", "Locked by Ann", "body.title"],
    "errors.caught": "Ann",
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
    "streams.read": "Tell me a story ",
    "streams.leave": "Tell",
    "streams.before": { words: [], end: "filtered: secret", status: 422 },
    "streams.after": { words: ["this", "is"], end: "filtered: secret", status: 200 },
    "streams.invalid": "VALIDATION_ERROR",
    "streams.again": "TypeError",
  });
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
