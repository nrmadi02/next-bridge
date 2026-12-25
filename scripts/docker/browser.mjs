// Calls the app through a proxy with HTTPS in Chromium, which uses HTTP/2, unlike the `fetch` of Node.js.
// The argument is the URL of the proxy.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { check, finish } from "./check.mjs";

const { chromium } = createRequire(join(import.meta.dirname, "../../examples/demo/package.json"))("@playwright/test");

const url = process.argv[2];
const MB = 1024 * 1024;

const browser = await chromium.launch();
/** A page with the client of the app, without the cookies of the other checks. The certificate is not from a public CA. */
async function open() {
  const context = await browser.newContext({ baseURL: url, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await page.goto("/browser");
  await page.waitForFunction(() => window.api);
  return page;
}

for (const [runtime, name] of [["go", "Go"], ["ts", "TypeScript"]]) {
  await check(`${name}: calls use HTTP/2`, async () => {
    const page = await open();
    const protocol = await page.evaluate(async (runtime) => {
      await window.api[runtime].people.getById("a b");
      return performance.getEntriesByType("resource").find((entry) => entry.name.includes("/people/")).nextHopProtocol;
    }, runtime);
    assert.equal(protocol, "h2");
  });

  await check(`${name}: the chunks of a stream arrive one by one`, async () => {
    const page = await open();
    const times = await page.evaluate(async (runtime) => {
      const times = [];
      for await (const _ of window.api[runtime].ticks.watch.stream({ limit: 5 })) times.push(performance.now());
      return times;
    }, runtime);
    assert.equal(times.length, 5);
    // They are sent over 1200 ms. If something holds them back, they arrive together.
    assert.ok(times[4] - times[0] >= 600, `all chunks arrived within ${times[4] - times[0]} ms`);
  });

  await check(`${name}: the handler stops when the page leaves a silent stream`, async () => {
    const page = await open();
    const { before, after } = await page.evaluate(async (runtime) => {
      const { ticks } = window.api[runtime];
      const sleep = (time) => new Promise((resolve) => setTimeout(resolve, time));
      const before = (await ticks.stopped()).count;
      for await (const _ of ticks.watch.stream({ limit: 1, hold: true })) {
        await sleep(1000); // until the handler waits
        break;
      }
      // Shorter than the 15 seconds between two signs of life, which would also show that the page has left.
      let after = before;
      for (let i = 0; i < 100 && after === before; i++) {
        await sleep(100);
        after = (await ticks.stopped()).count;
      }
      return { before, after };
    }, runtime);
    assert.equal(after, before + 1);
  });

  await check(`${name}: a Secure cookie comes back, also from a Server Component`, async () => {
    const page = await open();
    const current = () =>
      page.evaluate(async (runtime) => {
        const result = await window.api[runtime].session.current.safe();
        return result.ok ? result.data.name : result.error.code;
      }, runtime);
    assert.equal(await current(), "UNAUTHORIZED");
    await page.evaluate((runtime) => window.api[runtime].session.login({ body: { name: "Ann" } }), runtime);
    assert.equal(await current(), "Ann");
    const [cookie] = await page.context().cookies();
    assert.deepEqual([cookie.name, cookie.secure, cookie.httpOnly], ["__Host-session", true, true]);
    await page.goto("/session");
    await page.getByText("Go knows Ann, TypeScript knows Ann").waitFor({ timeout: 10_000 });
  });

  await check(`${name}: a guard refuses a large upload, and the next one arrives`, async () => {
    const page = await open();
    const results = await page.evaluate(
      async ([runtime, size]) => {
        const { login, upload } = window.api[runtime].session;
        const send = async () => {
          const result = await upload.safe({ file: new File([new Uint8Array(size)], "document.bin") });
          return result.ok ? result.data : result.error.code;
        };
        const refused = [];
        for (let i = 0; i < 5; i++) refused.push(await send());
        await login({ body: { name: "Ann" } });
        return [refused, await send()];
      },
      [runtime, 9 * MB],
    );
    assert.deepEqual(results, [Array(5).fill("UNAUTHORIZED"), { user: "Ann", size: 9 * MB }]);
  });

  await check(`${name}: the route refuses an upload above its limit`, async () => {
    const page = await open();
    const code = await page.evaluate(
      async ([runtime, size]) => {
        const result = await window.api[runtime].documents.upload.safe({ file: new File([new Uint8Array(size)], "document.bin") });
        return result.ok ? "accepted" : result.error.code;
      },
      [runtime, 11 * MB],
    );
    assert.equal(code, "PAYLOAD_TOO_LARGE");
  });

  await check(`${name}: a complete download arrives, and a broken one is an error`, async () => {
    const page = await open();
    const results = await page.evaluate(
      async ([runtime, size]) => {
        const { download } = window.api[runtime].documents;
        const { blob, filename } = await download({ size });
        const broken = await download.safe({ size: 100_000, broken: true });
        return [filename, blob.size, broken.ok ? "half a file looked complete" : broken.error.code];
      },
      [runtime, 3 * MB],
    );
    assert.deepEqual(results, ["document.txt", 3 * MB, "NETWORK_ERROR"]);
  });
}

await browser.close();
finish();
