import { expect, type Page, test } from "@playwright/test";
import { type Runtime, runtimes } from "../../lib/calls";

type Read = { stored: string | undefined; browser: Record<Runtime, string>; action: Record<Runtime, string> };

const log = (page: Page) => page.getByTestId("log").getByRole("listitem");

async function set(page: Page, writer: Runtime, from: "browser" | "action", value: string): Promise<void> {
  if (from === "browser") {
    const status = await page.evaluate(
      async ([url, body]) =>
        (await fetch(url!, { method: "PUT", headers: { "content-type": "application/json" }, body: body! })).status,
      [`/api/${writer}/lab/cookies`, JSON.stringify({ value })],
    );
    expect(status).toBe(204);
  } else {
    await page.getByLabel("Value").fill(value);
    await page.getByRole("button", { name: `Set cookie with ${writer}` }).click();
    await expect(log(page).last()).toHaveText(`set ${writer}`);
  }
}

/** What the browser has stored, and what both runtimes read from it, directly and in a Server Action. */
async function read(page: Page): Promise<Read> {
  const stored = (await page.context().cookies()).find(({ name }) => name === "probe")?.value;
  const [go, ts] = await page.evaluate(() =>
    Promise.all(["go", "ts"].map(async (runtime) => (await (await fetch(`/api/${runtime}/lab/cookies`)).json()).value)),
  );
  await page.getByRole("button", { name: "Read cookie" }).click();
  await expect(log(page).last()).toHaveText(/^read /);
  const action = JSON.parse(((await log(page).last().textContent()) as string).slice("read ".length));
  return { stored, browser: { go, ts }, action };
}

for (const { kind, value } of [
  { kind: "hex", value: "00ff17ab" },
  { kind: "base64url without padding", value: "-_8tX3-_YQ" },
  { kind: "base64", value: "+/8tX3+/YQ==" },
]) {
  for (const from of ["browser", "action"] as const) {
    for (const writer of runtimes) {
      test(`cookie with ${kind}, set by ${writer} from the ${from}`, async ({ page }) => {
        await page.goto("/actions");
        await set(page, writer, from, value);
        const result = await read(page);
        console.log(JSON.stringify({ kind, from, writer, ...result }));

        // Known difference: TypeScript and Next.js encode the value, and Go does not decode it.
        // So only values that need no encoding are safe.
        const encoded = from === "action" || writer === "ts" ? encodeURIComponent(value) : value;
        expect(result).toEqual({
          stored: encoded,
          browser: { go: encoded, ts: value },
          action: { go: encoded, ts: value },
        });
      });
    }
  }
}

// The headers of the request that started the action have the old session.
for (const runtime of runtimes) {
  test(`the second call in a Server Action has the cookies of the first, with ${runtime}`, async ({ page }) => {
    await page.goto("/actions");
    const login = async (user: string) => {
      const lines = await log(page).count();
      await page.getByLabel("Value").fill(user);
      await page.getByRole("button", { name: `Log in with ${runtime}` }).click();
      await expect(log(page)).toHaveCount(lines + 1);
      return log(page).last().textContent();
    };
    expect(await login("alice")).toBe(`login ${runtime}: alice`);
    expect(await login("bob")).toBe(`login ${runtime}: bob`);
    const session = (await page.context().cookies()).find(({ name }) => name === "session");
    expect(session?.value).toBe("bob");
  });
}
