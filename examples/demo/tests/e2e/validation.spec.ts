import { expect, type Page, test } from "@playwright/test";
import { type Runtime, runtimes } from "../../lib/calls";

/** Lists the requests to the API from now on. */
function apiRequests(page: Page): string[] {
  const requests: string[] = [];
  page.on("request", (request) => {
    const { pathname, search } = new URL(request.url());
    if (pathname.startsWith("/api/")) requests.push(`${request.method()} ${pathname}${search}`);
  });
  return requests;
}

const POST_ID = "11111111-1111-4111-8111-111111111111";

/** Operations of `posts`. Both runtimes check them in the browser. */
const inputs: { operation: "create" | "update" | "list"; input: object; paths: string[] }[] = [
  {
    operation: "create",
    input: { body: { title: "x", status: "deleted", tags: ["ok", "", ""], note: "n".repeat(501) } },
    paths: ["body.title", "body.status", "body.tags.1", "body.tags.2", "body.note"],
  },
  { operation: "create", input: { body: {} }, paths: ["body.title", "body.status", "body.tags"] },
  // Two characters, but four UTF-16 units.
  { operation: "create", input: { body: { title: "😀😀", status: "draft", tags: [] } }, paths: ["body.title"] },
  { operation: "update", input: { id: "1", body: { title: "x", version: 1 } }, paths: ["id", "body.title"] },
  { operation: "update", input: { id: POST_ID.replace("8", "g"), body: { title: "abc", version: 1 } }, paths: ["id"] },
  { operation: "update", input: { id: POST_ID, body: { title: "abc", version: 2 ** 31 } }, paths: ["body.version"] },
  { operation: "list", input: { status: "deleted", limit: 101 }, paths: ["status", "limit"] },
];

for (const runtime of runtimes) {
  test.describe(runtime, () => {
    test("invalid input is not sent, and the error is the one of the server", async ({ page }) => {
      const requests = apiRequests(page);
      await page.goto("/lab");
      await page.waitForFunction(() => window.demo);
      for (const { operation, input, paths } of inputs) {
        const run = (client: "api" | "unchecked", way: "throw" | "safe" | "validate") =>
          page.evaluate(async ({ client, way, runtime, operation, input }) => {
            const call = (window.demo![client] as any)[runtime].posts[operation];
            const error = way === "throw" ? await call(input).catch((error: unknown) => error) : (await call[way](input)).error;
            const { name, code, status, data } = error;
            return { name, code, status, paths: data.issues.map(({ path }: { path: string }) => path) };
          }, { client, way, runtime, operation, input });

        const expected = { name: "BridgeError", code: "VALIDATION_ERROR", status: undefined, paths };
        for (const way of ["throw", "safe", "validate"] as const) expect(await run("api", way)).toEqual(expected);
        expect(requests).toEqual([]);
        expect(await run("unchecked", "safe")).toEqual({ ...expected, status: 400 });
        expect(requests.splice(0)).toHaveLength(1);
      }
    });

    test("a guard does not change what the browser checks before it sends", async ({ page }) => {
      const requests = apiRequests(page);
      await page.goto("/lab");
      await page.waitForFunction(() => window.demo);
      const save = (client: "api" | "unchecked", text: string) =>
        page.evaluate(async ({ client, runtime, text }) => {
          const result = await window.demo![client][runtime].lab.guard.save.safe({ body: { text } });
          return result.ok ? result.data : { code: result.error.code, status: result.error.status };
        }, { client, runtime, text });

      const notSent = { code: "VALIDATION_ERROR", status: undefined };
      const unauthorized = { code: "UNAUTHORIZED", status: 401 };
      expect(await save("api", "")).toEqual(notSent);
      expect(requests).toEqual([]);
      expect(await save("api", "hi")).toEqual(unauthorized);
      expect(await save("unchecked", "")).toEqual(unauthorized);

      await page.evaluate((runtime) => window.demo!.api[runtime].session.login({ body: { user: "alice" } }), runtime);
      requests.length = 0;
      expect(await save("api", "")).toEqual(notSent);
      expect(requests).toEqual([]);
      expect(await save("unchecked", "")).toEqual({ code: "VALIDATION_ERROR", status: 400 });
      expect(await save("api", "hi")).toEqual({ user: "alice", text: "hi" });
    });

    test("a form shows all errors per field, and is sent once it is valid", async ({ page }) => {
      const requests = apiRequests(page);
      await page.goto("/form");
      const form = page.getByTestId(runtime);
      const errors = (field: string) => form.getByTestId(`${field}-errors`).getByRole("listitem");
      const title = form.getByLabel("Title");
      const status = form.getByTestId("status");

      // While typing, only for the fields that were changed.
      await title.fill("ab");
      await expect(errors("title")).toHaveText([/^body\.title: ./]);
      await expect(title).toHaveAttribute("aria-invalid", "true");
      await expect(errors("status")).toHaveCount(0);
      await title.fill("abc");
      await expect(errors("title")).toHaveCount(0);
      await form.getByLabel("Tags").fill("a,,b,");
      await expect(errors("tags")).toHaveText([/^body\.tags\.1: ./, /^body\.tags\.3: ./]);
      await expect(status).toHaveText("editing");

      await title.fill("");
      await form.getByLabel("Note").fill("n".repeat(501));
      await form.getByRole("button", { name: "Create" }).click();
      await expect(status).toHaveText("VALIDATION_ERROR");
      for (const [field, count] of Object.entries({ title: 1, status: 1, tags: 2, note: 1 })) {
        await expect(errors(field)).toHaveCount(count);
      }
      expect(requests).toEqual([]);

      await title.fill(`A valid title for ${runtime}`);
      await form.getByLabel("Status").selectOption("draft");
      await form.getByLabel("Tags").fill("form");
      await form.getByLabel("Note").fill("");
      await form.getByRole("button", { name: "Create" }).click();
      await expect(status).toHaveText(`created: A valid title for ${runtime}`);
      await expect(form.getByRole("listitem")).toHaveCount(0);
      expect(requests).toEqual([`POST /api/${runtime satisfies Runtime}/posts`]);
    });
  });
}

test("a stream with invalid input fails in the loop, without a request", async ({ page }) => {
  const requests = apiRequests(page);
  await page.goto("/lab");
  await page.waitForFunction(() => window.demo);
  const result = await page.evaluate(async () => {
    const { send } = window.demo!.api.go.chat;
    const stream = send.stream({ body: { prompt: "" } });
    try {
      for await (const _ of stream);
      return "no error";
    } catch (error) {
      return send.isError(error, "VALIDATION_ERROR") && error.data.issues.map(({ path }) => path);
    }
  });
  expect(result).toEqual(["body.prompt"]);
  expect(requests).toEqual([]);
});
