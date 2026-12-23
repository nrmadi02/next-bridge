import { expect, type Locator, type Page, test } from "@playwright/test";
import { type Runtime, runtimes } from "../../lib/calls";
import { uniqueId } from "../ticks";

/** Lists the requests of the browser to the posts of one runtime from now on, such as "GET /api/go/posts". */
function postsRequests(page: Page, runtime: Runtime): string[] {
  const requests: string[] = [];
  page.on("request", (request) => {
    const { pathname, search } = new URL(request.url());
    if (pathname.startsWith(`/api/${runtime}/posts`)) requests.push(`${request.method()} ${pathname}${search}`);
  });
  return requests;
}

/** Creates a post without the page, so the list that the server loads has it. */
async function createPost(page: Page, runtime: Runtime): Promise<{ id: string; title: string }> {
  const title = uniqueId("adapters");
  const response = await page.request.post(`/api/${runtime}/posts`, { data: { title, status: "published", tags: [] } });
  expect(response.status()).toBe(201);
  return { id: (await response.json()).id, title };
}

/** Clicks until React is ready and reacts to it. */
async function openPost(section: Locator, title: string): Promise<void> {
  await expect(async () => {
    await section.getByRole("button", { name: title }).click();
    await expect(section.getByTestId("detail")).toBeVisible({ timeout: 1000 });
  }).toPass();
}

for (const path of ["/react-query", "/swr"]) {
  for (const runtime of runtimes) {
    test.describe(`${path} with ${runtime}`, () => {
      test("the browser does not load the list that the server has loaded", async ({ page }) => {
        const post = await createPost(page, runtime);
        const requests = postsRequests(page, runtime);
        const response = await page.goto(path);
        expect(await response!.text()).toContain(post.title);

        const section = page.getByTestId(runtime);
        await openPost(section, post.title);
        await expect(section.getByTestId("detail")).toHaveText(`${post.title}, published, version 1`);
        // The page has loaded, is interactive, and has called the API. A second request for the list would be here.
        expect([...new Set(requests)]).toEqual([`GET /api/${runtime}/posts/${post.id}`]);
      });

      test("a mutation loads the list again", async ({ page }) => {
        const post = await createPost(page, runtime);
        await page.goto(path);
        const section = page.getByTestId(runtime);
        await openPost(section, post.title);
        await expect(section.getByTestId("detail")).toContainText(post.title);

        const requests = postsRequests(page, runtime);
        const title = uniqueId("created");
        await section.getByLabel("Title").fill(title);
        await section.getByRole("button", { name: "Create", exact: true }).click();
        await expect(section.getByTestId("status")).toHaveText("success");
        await expect(section.getByRole("button", { name: title })).toBeVisible();
        expect(requests).toEqual([`POST /api/${runtime}/posts`, `GET /api/${runtime}/posts`]);

        await openPost(section, title);
        await expect(section.getByTestId("detail")).toHaveText(`${title}, draft, version 1`);
      });
    });
  }
}

for (const runtime of runtimes) {
  test(`React Query aborts the request of a component that is gone, with ${runtime}`, async ({ page }) => {
    const post = await createPost(page, runtime);
    // Holds the requests, so only the browser can end them. In development, React mounts the component twice.
    const url = `**/api/${runtime}/posts/${post.id}`;
    await page.route(url, () => {});
    let running = 0;
    const failures: (string | undefined)[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith(post.id)) running++;
    });
    page.on("requestfailed", (request) => {
      if (!request.url().endsWith(post.id)) return;
      running--;
      failures.push(request.failure()?.errorText);
    });

    await page.goto("/react-query");
    const section = page.getByTestId(runtime);
    await openPost(section, post.title);
    await expect.poll(() => running).toBe(1);
    await expect(section.getByTestId("detail")).toHaveText("Loading");
    await section.getByRole("button", { name: "Close" }).click();
    await expect.poll(() => running).toBe(0);
    expect(new Set(failures)).toEqual(new Set(["net::ERR_ABORTED"]));

    // The next visit starts again.
    await page.unroute(url);
    await openPost(section, post.title);
    await expect(section.getByTestId("detail")).toHaveText(`${post.title}, published, version 1`);
  });
}
