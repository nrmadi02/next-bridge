import { expect, type Locator, type Page, test } from "@playwright/test";

const isGo = process.env.DOCS_RUNTIME === "go";

const texts = {
  name: "Use 3 to 60 characters",
  code: "Start the code with P-",
  price: "Enter a whole number, at least 1",
  stock: "Enter a whole number, or nothing",
  tag: "Use at least 2 characters",
  tags: "Use at most 3 tags",
  acrossFields: "Enter a stock, or keep the product as a draft",
};

/** The bodies of all requests that change something. */
function requestsOf(page: Page) {
  const requests: { url: string; body: unknown }[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET") return;
    requests.push({ url: new URL(request.url()).pathname, body: request.headers()["content-type"]?.includes("json") ? request.postDataJSON() : "form" });
  });
  return requests;
}

/** Answers the next request instead of the server. */
const answerOnce = (page: Page, url: string, status: number, error: object) =>
  page.route(url, (route) => route.fulfill({ status, json: error }), { times: 1 });

const hasProblem = (field: Locator, text: string) => expect(field).toHaveAccessibleDescription(text);

/** Types until React handles the input, which is a moment after the page appears. */
async function typeUntil(field: Locator, value: string, text: string) {
  await expect(async () => {
    await field.fill("");
    await field.fill(value);
    await expect(field).toHaveAccessibleDescription(text, { timeout: 500 });
  }).toPass();
}

for (const [library, path] of [["React Hook Form", "/products/new"], ["TanStack Form", "/products/tanstack"]] as const) {
  test.describe(library, () => {
    test("shows a problem while someone types, without a request", async ({ page }) => {
      const requests = requestsOf(page);
      await page.goto(path);
      await typeUntil(page.getByLabel("Name"), "La", texts.name);
      await hasProblem(page.getByLabel("Price"), ""); // only the field that changed
      await page.getByLabel("Name").pressSequentially("mp");
      await hasProblem(page.getByLabel("Name"), "");
      expect(requests).toEqual([]);
    });

    test("shows all problems at once, without a request", async ({ page }) => {
      const requests = requestsOf(page);
      await page.goto(path);
      await typeUntil(page.getByLabel("Name"), "La", texts.name);
      await page.getByLabel("Stock").fill("1.5");
      await page.getByRole("button", { name: "Add a tag" }).click();
      await page.getByRole("button", { name: "Add a tag" }).click();
      await page.getByLabel("Tag 1").fill("home");
      await page.getByLabel("Tag 2").fill("x");
      await page.getByRole("button", { name: "Create" }).click();
      await hasProblem(page.getByLabel("Name"), texts.name);
      await hasProblem(page.getByLabel("Price"), texts.price); // empty, so its value is NaN
      await hasProblem(page.getByLabel("Stock"), texts.stock);
      await hasProblem(page.getByLabel("Tag 1"), "");
      await hasProblem(page.getByLabel("Tag 2"), texts.tag);
      // The browser does not check `startswith` of Go.
      await hasProblem(page.getByLabel("Code"), isGo ? "" : texts.code);
      expect(requests).toEqual([]);
    });

    test("shows a problem with a list as a whole", async ({ page }) => {
      await page.goto(path);
      await typeUntil(page.getByLabel("Name"), "Lamp", "");
      for (let i = 1; i <= 4; i++) {
        await expect(async () => {
          if (!(await page.getByLabel(`Tag ${i}`).isVisible())) await page.getByRole("button", { name: "Add a tag" }).click();
          await page.getByLabel(`Tag ${i}`).fill("home", { timeout: 500 });
        }).toPass();
      }
      await page.getByRole("button", { name: "Create" }).click();
      await expect(page.getByText(texts.tags)).toBeVisible();
    });

    /** Fills the form with an input that the browser accepts. */
    async function fill(page: Page) {
      await typeUntil(page.getByLabel("Name"), "La", texts.name);
      await page.getByLabel("Name").fill("Lamp");
      await page.getByLabel("Code").fill("P-1");
      await page.getByLabel("Price").fill("20");
      await page.getByRole("button", { name: "Add a tag" }).click();
      await page.getByLabel("Tag 1").fill("home");
    }
    const create = (page: Page) => page.getByRole("button", { name: "Create" }).click();

    test("sends a valid form once", async ({ page }) => {
      const requests = requestsOf(page);
      await page.goto(path);
      await fill(page);
      // Slow, so that the second click comes before the response.
      await page.route("**/api/products", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 500));
        await route.continue();
      });
      await page.getByRole("button", { name: "Create" }).dblclick();
      await expect(page.getByRole("button", { name: "Create" })).toBeDisabled();
      await expect(page.getByText("Created 43")).toBeVisible();
      await page.waitForLoadState("networkidle");
      const stock = library === "TanStack Form" ? { stock: null } : {}; // left out with `undefined`
      expect(requests).toEqual([
        { url: "/api/products", body: { name: "Lamp", code: "P-1", price: 20, status: "draft", tags: ["home"], ...stock } },
      ]);
    });

    test("shows a problem that only the server finds", async ({ page }) => {
      const requests = requestsOf(page);
      await page.goto(path);
      await fill(page);
      await page.getByLabel("Code").fill("1");
      await create(page);
      await hasProblem(page.getByLabel("Code"), texts.code);
      await hasProblem(page.getByLabel("Name"), "");
      expect(requests).toHaveLength(isGo ? 1 : 0);
      await page.getByLabel("Code").fill("P-1");
      await hasProblem(page.getByLabel("Code"), "");
      await create(page);
      await expect(page.getByText("Created 43")).toBeVisible();
    });

    test("shows the issues of the server at their fields", async ({ page }) => {
      await page.goto(path);
      await fill(page);
      // As if the page is from before a deployment with stricter rules.
      await page.route("**/api/products", (route) =>
        route.continue({ postData: { ...route.request().postDataJSON(), name: "La", tags: ["x"] } }),
      );
      await create(page);
      await hasProblem(page.getByLabel("Name"), texts.name);
      await hasProblem(page.getByLabel("Tag 1"), texts.tag);
      await hasProblem(page.getByLabel("Price"), "");
      await page.unroute("**/api/products");
      await page.getByLabel("Name").fill("Lamp 2");
      await page.getByLabel("Tag 1").fill("office");
      await create(page);
      await expect(page.getByText("Created 43")).toBeVisible();
    });

    test("shows an error of the route at its field", async ({ page }) => {
      await page.goto(path);
      await fill(page);
      await page.getByLabel("Name").fill("Desk");
      await create(page);
      await hasProblem(page.getByLabel("Name"), "This name is taken");
      await page.getByLabel("Name").fill("Chair");
      await create(page);
      await expect(page.getByText("Created 43")).toBeVisible();
    });

    test("can be sent again without a change", async ({ page }) => {
      await page.goto(path);
      await fill(page);
      // The server rejects the form once, for reasons that are gone a moment later.
      const issues = ["body.name", "body.tags", "body.status", "body.color"].map((path) => ({ path, message: `bad ${path}` }));
      await answerOnce(page, "**/api/products", 400, { code: "VALIDATION_ERROR", message: "The input is not valid", data: { issues } });
      await create(page);
      await hasProblem(page.getByLabel("Name"), texts.name);
      await expect(page.getByText(texts.tags)).toBeVisible();
      await expect(page.getByRole("alert").filter({ hasText: "bad body.color" })).toBeVisible(); // has no input
      await create(page);
      await expect(page.getByText("Created 43")).toBeVisible();
      await hasProblem(page.getByLabel("Name"), "");
      await expect(page.getByText("bad body.color")).toBeHidden();

      // The result of the last attempt goes away with the next one.
      await answerOnce(page, "**/api/products", 500, { code: "INTERNAL_SERVER_ERROR", message: "Internal server error", data: {} });
      await create(page);
      await expect(page.getByText("The product was not saved")).toBeVisible();
      await expect(page.getByText("Created 43")).toBeHidden();
    });

    test("shows a problem that belongs to no field", async ({ page }) => {
      const requests = requestsOf(page);
      await page.goto(path);
      await fill(page);
      await page.getByLabel("Status").selectOption("published");
      await create(page);
      await expect(page.getByText(texts.acrossFields)).toBeVisible();
      expect(requests).toHaveLength(isGo ? 1 : 0); // the browser does not run `Validate` of Go
      await page.getByLabel("Stock").fill("5");
      await create(page);
      await expect(page.getByText("Created 43")).toBeVisible();
      await expect(page.getByText(texts.acrossFields)).toBeHidden();
    });

    test("can be sent again after a failure", async ({ page }) => {
      await page.goto(path);
      await fill(page);
      await page.route("**/api/products", (route) => route.abort());
      await create(page);
      await expect(page.getByText("The product was not saved")).toBeVisible();
      await page.unroute("**/api/products");
      await create(page);
      await expect(page.getByText("Created 43")).toBeVisible();
      await expect(page.getByText("The product was not saved")).toBeHidden();
    });
  });
}

test("a form changes a product", async ({ page }) => {
  const requests = requestsOf(page);
  await page.goto("/products/edit");
  await expect(page.getByLabel("Name")).toHaveValue("Lamp");
  await typeUntil(page.getByLabel("Name"), "La", texts.name);
  await page.getByLabel("Price").fill("");
  await hasProblem(page.getByLabel("Price"), texts.price);
  await page.getByRole("button", { name: "Save" }).click();
  expect(requests).toEqual([]);
  await page.getByLabel("Name").fill("Big lamp");
  await page.getByLabel("Price").fill("30");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved")).toBeVisible();
  // The path parameter has no input. It comes from `defaultValues`.
  expect(requests).toEqual([{ url: "/api/products/1", body: { name: "Big lamp", price: 30 } }]);
});

test("a form without a library checks its input", async ({ page }) => {
  const requests = requestsOf(page);
  await page.goto("/products/rename");
  await typeUntil(page.getByLabel("Name"), "La", texts.name);
  await page.getByRole("button", { name: "Save" }).click();
  await hasProblem(page.getByLabel("Name"), texts.name);
  expect(requests).toEqual([]);
  await page.getByLabel("Name").fill("Big lamp");
  await hasProblem(page.getByLabel("Name"), "");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved")).toBeVisible();
  expect(requests).toEqual([{ url: "/api/products/1", body: { name: "Big lamp", price: 20 } }]);
});

test("a form without a library shows only the last result", async ({ page }) => {
  const requests = requestsOf(page);
  const name = page.getByLabel("Name");
  const save = page.getByRole("button", { name: "Save" });
  await page.goto("/products/rename");
  await typeUntil(name, "La", texts.name);
  await name.fill("Big lamp");
  await page.route("**/api/products/1", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue();
  });
  await save.dblclick();
  await expect(page.getByText("Saved")).toBeVisible();
  expect(requests).toHaveLength(1);
  await page.unroute("**/api/products/1");

  await name.fill("La");
  await save.click();
  await hasProblem(name, texts.name);
  await expect(page.getByText("Saved")).toBeHidden();
  await name.fill("Big lamp");

  // A problem that is not about the name is not shown as one.
  const issues = [{ path: "id", message: "bad id" }];
  await answerOnce(page, "**/api/products/1", 400, { code: "VALIDATION_ERROR", message: "The input is not valid", data: { issues } });
  await save.click();
  await expect(page.getByText("bad id")).toBeVisible();
  await hasProblem(name, "");
  await save.click();
  await expect(page.getByText("Saved")).toBeVisible();
  await expect(page.getByText("bad id")).toBeHidden();
});

test("a form shows a problem with a value that has no input", async ({ page }) => {
  await page.goto("/products/edit");
  await typeUntil(page.getByLabel("Name"), "La", texts.name);
  await page.getByLabel("Name").fill("Big lamp");
  const issues = [{ path: "id", message: "bad id" }];
  await answerOnce(page, "**/api/products/1", 400, { code: "VALIDATION_ERROR", message: "The input is not valid", data: { issues } });
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("bad id")).toBeVisible();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved")).toBeVisible();
});

test("a form uploads a file with a Controller", async ({ page }) => {
  const requests = requestsOf(page);
  await page.goto("/documents/new");
  await expect(async () => {
    await page.getByLabel("Title").fill("Contract");
    await page.getByRole("button", { name: "Upload" }).click();
    await expect(page.getByText("Choose a file")).toBeVisible({ timeout: 500 });
  }).toPass();
  // The schema of the TypeScript route is in route.ts, so only the server checks it.
  if (isGo) expect(requests).toEqual([]);
  requests.length = 0;
  await page.getByLabel("File").setInputFiles({ name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("content") });
  await page.getByRole("button", { name: "Upload" }).click();
  await expect(page.getByText("Uploaded 7 bytes")).toBeVisible();
  await expect(page.getByText("Choose a file")).toBeHidden();
  expect(requests).toEqual([{ url: "/api/documents", body: "form" }]);
});
