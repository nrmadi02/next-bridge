import { expect, type Page, test } from "@playwright/test";
import { runtimes } from "../../lib/calls";
import { expected, expectedWithValidators } from "./expected";

const outcomes = async (page: Page, runtime: string) =>
  JSON.parse((await page.getByTestId(runtime).textContent()) as string);

for (const { name, path } of [
  { name: "Client Component", path: "/client" },
  { name: "Server Action", path: "/actions" },
]) {
  for (const runtime of runtimes) {
    test(`${name} calls ${runtime}`, async ({ page }) => {
      const requests: string[] = [];
      page.on("request", (request) => requests.push(new URL(request.url()).pathname));
      await page.goto(path);
      await page.getByRole("button", { name: `Call ${runtime}` }).click();
      await expect(page.getByTestId(runtime)).toBeVisible();
      expect(await outcomes(page, runtime)).toEqual(path === "/client" ? expectedWithValidators(runtime) : expected);
      // The browser calls the API itself only from the Client Component.
      expect(requests.some((path) => path.startsWith(`/api/${runtime}/`))).toBe(path === "/client");
    });
  }
}

for (const runtime of runtimes) {
  test(`the browser client without validators calls ${runtime}`, async ({ page }) => {
    await page.goto("/lab");
    await page.waitForFunction(() => window.demo);
    const outcomes = await page.evaluate((runtime) => window.demo!.runCalls(window.demo!.unchecked[runtime]), runtime);
    // Here, the errors for invalid input are from the server.
    expect(outcomes).toEqual(expected);
  });
}

test("Server Component calls both and forwards the cookies", async ({ page }) => {
  await page.goto("/rsc");
  for (const runtime of runtimes) {
    expect(await outcomes(page, runtime)).toEqual(expected);
    await expect(page.getByTestId(`${runtime}-user`)).toHaveText("UNAUTHORIZED");
  }

  // The cookie is set by one runtime and read by both.
  for (const writer of runtimes) {
    const user = `alice${writer}`;
    await page.evaluate(
      ([url, body]) => fetch(url!, { method: "POST", headers: { "content-type": "application/json" }, body: body! }),
      [`/api/${writer}/session`, JSON.stringify({ user })],
    );
    await page.reload();
    for (const reader of runtimes) await expect(page.getByTestId(`${reader}-user`)).toHaveText(user);
  }
});
