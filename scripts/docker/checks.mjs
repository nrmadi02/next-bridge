// Calls the app through nginx, as a browser and as another program. Runs in the folder of the app, with
// the URL of nginx as argument. Every check has a name, and all of them run, also after one has failed.
import assert from "node:assert/strict";
import { request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const url = process.argv[2];
/** Shorter than the 15 seconds between two signs of life, which would also show that the caller has left. */
const SOON = 10_000;
const MB = 1024 * 1024;

let failed = 0;
async function check(name, action) {
  const started = Date.now();
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(reject, 60_000, new Error("no result after 60 s"));
  });
  try {
    await Promise.race([action(), late]);
    console.log(`  ok      ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    failed++;
    console.log(`  FAILED  ${name} (${Date.now() - started} ms)\n${String(error?.stack ?? error).replace(/^/gm, "          ")}`);
    if (error?.cause) console.log(`          cause: ${error.cause.stack ?? error.cause}`);
  } finally {
    clearTimeout(timer);
  }
}

/** Sends exactly these headers. `fetch` adds some of its own. Does not wait until `body` is sent. */
function send(method, path, headers, body = "") {
  return new Promise((resolve, reject) => {
    const sent = request(new URL(path, url), { method, headers, agent: false, signal: AbortSignal.timeout(SOON) }, async (response) => {
      try {
        let text = "";
        for await (const chunk of response.setEncoding("utf8")) text += chunk;
        resolve({ status: response.statusCode, type: response.headers["content-type"] ?? "", text });
      } catch (error) {
        reject(error);
      } finally {
        sent.destroy();
      }
    });
    sent.on("error", reject);
    sent.write(body);
    // An upload that is refused is never complete.
    if (Number(headers["Content-Length"]) === Buffer.byteLength(body)) sent.end();
  });
}

await check("JSON for a Server Component", async () => {
  const response = await fetch(new URL("/server", url), { signal: AbortSignal.timeout(30_000) });
  const html = await response.text();
  assert.equal(response.status, 200, html);
  assert.ok(html.includes("Go got a b, TypeScript got a b, the streams got 6"), `the page has no result of the calls:\n${html}`);
});

// This file also makes it possible to import the client of the app, and reads the same argument.
await check("JSON, errors, and short streams with api.client", () => import("../fresh-app/call-client.mjs"));

const { api } = await import(pathToFileURL(`${process.cwd()}/lib/api.client.ts`).href);

for (const [runtime, name] of [["go", "Go"], ["ts", "TypeScript"]]) {
  const { ticks, documents } = api[runtime];

  await check(`${name}: the chunks of a stream arrive one by one`, async () => {
    const times = [];
    const signal = AbortSignal.timeout(SOON);
    for await (const { index } of ticks.watch.stream({ limit: 5 }, { signal })) {
      assert.equal(index, times.length);
      times.push(Date.now());
    }
    assert.equal(times.length, 5);
    // They are sent over 1200 ms. If something holds them back, they arrive together.
    const span = times[4] - times[0];
    assert.ok(span >= 600, `all chunks arrived within ${span} ms`);
  });

  await check(`${name}: the handler stops when the caller leaves a silent stream`, async () => {
    const { count: before } = await ticks.stopped();
    let first;
    for await (const { index } of ticks.watch.stream({ limit: 1, hold: true }, { signal: AbortSignal.timeout(SOON) })) {
      first = index;
      await sleep(1000); // until the handler waits
      assert.equal((await ticks.stopped()).count, before, "the handler stopped before the caller left");
      break;
    }
    assert.equal(first, 0);
    for (const deadline = Date.now() + SOON; (await ticks.stopped()).count === before; await sleep(100)) {
      assert.ok(Date.now() < deadline, `the handler was still running ${SOON} ms after the caller left`);
    }
  });

  await check(`${name}: a POST without Sec-Fetch-Site passes, because nginx passes the Host header on`, async () => {
    const post = (origin) => send("POST", `/api/${runtime}/ticks`, { Origin: origin, "Content-Length": "0" });
    const own = await post(new URL(url).origin);
    assert.equal(own.status, 200, own.text);
    const other = await post("http://other.example");
    assert.equal(other.status, 403, other.text);
    assert.equal(JSON.parse(other.text).code, "CROSS_ORIGIN_REQUEST");
  });

  await check(`${name}: an upload below the limit of nginx arrives`, async () => {
    // More than 1 MB, the limit of nginx without client_max_body_size.
    const file = new File([new Uint8Array(5 * MB)], "document.bin");
    assert.deepEqual(await documents.upload({ file }), { size: 5 * MB });
  });

  await check(`${name}: nginx refuses an upload above its limit`, async () => {
    const headers = { "Content-Type": "multipart/form-data; boundary=x", "Content-Length": String(11 * MB) };
    const { status, type, text } = await send("POST", `/api/${runtime}/documents`, headers, "--x\r\n");
    assert.equal(status, 413, text);
    // next-bridge would answer with JSON.
    assert.match(type, /^text\/html/, text);
  });

  await check(`${name}: a complete download arrives`, async () => {
    const { blob, filename } = await documents.download({ size: 3 * MB });
    assert.equal(filename, "document.txt");
    assert.equal(await blob.text(), "x".repeat(3 * MB));
  });

  await check(`${name}: a broken download is an error`, async () => {
    const input = { size: 100_000, broken: true };
    const response = await fetch(new URL(documents.download.url(input), url));
    assert.equal(response.status, 200);
    await assert.rejects(response.arrayBuffer(), "half a file looked complete");
    const result = await documents.download.safe(input);
    assert.equal(result.ok, false, "half a file looked complete");
    assert.equal(result.error.code, "NETWORK_ERROR");
  });
}

console.log(failed ? `  ${failed} checks failed` : "  all checks passed");
process.exit(failed ? 1 : 0);
