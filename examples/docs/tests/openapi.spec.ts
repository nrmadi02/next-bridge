import { randomUUID } from "node:crypto";
import { type BrowserContext, expect, type Locator, type Page, test as base } from "@playwright/test";

// The pages of docs/guide/openapi.md.

const local = new URL(process.env.DOCS_URL!);
/** The same server. Both tools behave differently on a name such as "localhost". */
const publicOrigin = `http://app.example.com:${local.port}`;

/** Fails if a page logs an error, or sends a request to another server. */
const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ context }, use) => {
      const problems: string[] = [];
      const isOther = (url: URL) => /^(http|ws)s?:$/.test(url.protocol) && url.port !== local.port;
      await context.route(isOther, (route) => {
        problems.push(`request: ${route.request().url()}`);
        return route.abort();
      });
      context.on("console", (message) => {
        if (message.type() === "error") problems.push(`console: ${message.text()}`);
      });
      context.on("weberror", (error) => problems.push(`error: ${error.error().message}`));
      await use(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

async function logIn(context: BrowserContext) {
  const response = await context.request.post("/api/session", { data: { user: "ann", password: "example-ann" } });
  expect(response.status()).toBe(204);
  // The browser sends a "Secure" cookie over HTTP only to this computer, so the other name needs its own.
  const { name, value } = (await context.cookies()).find((cookie) => cookie.name === "session")!;
  await context.addCookies([{ name, value, url: publicOrigin, httpOnly: true, sameSite: "Lax" }]);
}

test("the document describes the routes and how to log in", async ({ context }) => {
  await logIn(context);
  const response = await context.request.get("/openapi.json");
  expect(response.headers()["cache-control"]).toBe("private, no-store");
  const document = await response.json();
  expect(document).toMatchObject({
    openapi: "3.1.0",
    "x-generated-by": "next-go-bridge",
    components: { securitySchemes: { session: { type: "apiKey", in: "cookie", name: "session" } } },
    security: [{ session: [] }],
  });

  // The same text from comments in Go and in TypeScript.
  expect(document.paths["/api/books/{id}"].get).toMatchObject({
    operationId: "books.getById",
    description: "Finds a book that is for sale.",
    parameters: [{ name: "id", description: "The ISBN, without dashes." }],
  });
  expect(document.components.schemas.Book.properties.price.description).toBe("In cents.");
});

test("visitors without a session do not get the document or the pages", async ({ page, request }) => {
  for (const headers of [{}, { Cookie: "session=wrong" }]) {
    const document = await request.get("/openapi.json", { headers });
    expect([document.status(), await document.json()]).toEqual([401, expect.objectContaining({ code: "UNAUTHORIZED" })]);
    const scalar = await request.get("/scalar", { headers, maxRedirects: 0 });
    expect([scalar.status(), scalar.headers().location, await scalar.text()]).toEqual([307, "/login", ""]);
    expect(await (await request.get("/swagger", { headers })).text()).not.toContain("/api/notes");
  }
  for (const path of ["/swagger", "/scalar"]) {
    await page.goto(path);
    await page.waitForURL("**/login");
    await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();
  }
});

/** Opens the page at an operation, and returns what the tests need to try it. */
type Tool = (page: Page, origin: string, method: "GET" | "POST", path: string) => Promise<{
  form: Locator;
  body: Locator;
  send: Locator;
  result: Locator;
}>;

const tools: Record<string, Tool> = {
  swagger: async (page, origin, method, path) => {
    await page.goto(`${origin}/swagger`);
    const form = page.locator(`.opblock-${method.toLowerCase()}`).filter({ has: page.locator(`[data-path="${path}"]`) });
    await form.locator(".opblock-summary-control").click();
    await form.getByRole("button", { name: "Try it out" }).click();
    return {
      form,
      body: form.locator("textarea.body-param__text"),
      send: form.getByRole("button", { name: "Execute" }),
      result: form.locator(".live-responses-table"),
    };
  },
  scalar: async (page, origin, method, path) => {
    await page.goto("about:blank"); // because a new hash alone does not load the page again
    await page.goto(`${origin}/scalar#tag/${path.split("/")[2]}/${method}${path}`);
    await page.getByRole("button", { name: `Test Request (${method.toLowerCase()} ${path})` }).click();
    const form = page.getByRole("dialog");
    return {
      form,
      body: form.locator(".cm-content[contenteditable=true]").last(),
      send: form.getByRole("button", { name: "Send" }).first(),
      result: form,
    };
  },
};

for (const [name, open] of Object.entries(tools)) {
  for (const origin of [local.origin, publicOrigin]) {
    test(`${name} on ${new URL(origin).hostname} shows the routes, and calls them with the session`, async ({ page, context }) => {
      await logIn(context);
      const text = `Note ${randomUUID().slice(0, 8)}`;

      const post = await open(page, origin, "POST", "/api/notes");
      await post.body.fill(JSON.stringify({ text }));
      const created = page.waitForResponse((response) => response.request().method() === "POST");
      await post.send.click();
      expect((await created).status()).toBe(200);
      await expect(post.result).toContainText(text);

      const get = await open(page, origin, "GET", "/api/notes");
      await get.send.click();
      await expect(get.result).toContainText(text);
      await expect(get.result).toContainText('"owner": "ann"');
    });
  }

  test(`${name} shows a stream`, async ({ page, context }) => {
    await logIn(context);
    const { body, send: button, result } = await open(page, local.origin, "POST", "/api/chat");
    await body.fill('{"prompt":"one two"}');
    await button.click();
    await expect(result).toContainText('{"text":"two"}');
  });

  test(`${name} uploads a file`, async ({ page, context }) => {
    await logIn(context);
    const { form, send: button, result } = await open(page, local.origin, "POST", "/api/documents");
    const file = { name: "report.txt", mimeType: "text/plain", buffer: Buffer.from("hello") };
    if (name === "swagger") {
      // Also for the optional `attachments`. Without a file, Swagger UI sends the text "string" there.
      for (const input of await form.locator("input[type=file]").all()) await input.setInputFiles(file);
      await form.locator("input[type=text]").fill("Report");
    } else {
      const row = (field: string) => form.getByRole("row").filter({ hasText: new RegExp(`^${field}`) });
      const chooser = page.waitForEvent("filechooser");
      await row("file").getByRole("button", { name: "Select File" }).click();
      await (await chooser).setFiles(file);
      await row("title").locator("[contenteditable=true]").last().fill("Report");
    }
    await button.click();
    await expect(result).toContainText('"name": "report.txt"');
    await expect(result).toContainText('"size": 5');
  });
}
