import { expect, test } from "@playwright/test";
import { expected } from "./expected";

// The other tests of direct calls are in tests/contract/transport.test.ts.

test("a login with a direct call reaches the browser and the next direct calls", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(new URL(request.url()).pathname));
  await page.goto("/direct");
  expect(JSON.parse((await page.getByTestId("ts").textContent()) as string)).toEqual(expected);
  await expect(page.getByTestId("page-user")).toHaveText("UNAUTHORIZED");

  // The second login proves that the action sees the new cookie, not the one that the request had.
  for (const user of ["alice", "bob"]) {
    await page.getByLabel("User").fill(user);
    await page.getByRole("button", { name: "Log in" }).click();
    await expect(page.getByTestId("action-user")).toHaveText(user);
    const session = (await page.context().cookies()).find(({ name }) => name === "session");
    expect(session).toMatchObject({ value: user, path: "/", httpOnly: true, sameSite: "Lax" });
    await page.reload();
    await expect(page.getByTestId("page-user")).toHaveText(user);
  }
  expect(requests.filter((path) => path.startsWith("/api/"))).toEqual([]);
});
