// Calls the handlers of the TypeScript routes without HTTP. Runs in the folder of the app.
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Node removes the types, but does not add extensions.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".")) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});

const BATCH = 2000;
const { NextRequest } = createRequire(join(process.cwd(), "package.json"))("next/server");
const load = (kind) => import(pathToFileURL(join(process.cwd(), `app/api/ts/${kind}/[id]/route.ts`)).href);
const routes = { plain: await load("plain"), bridge: await load("bridge") };
const body = JSON.stringify({ title: "A new post", email: "ann@example.com", count: 42, tags: ["go", "web", "next"] });

async function call(handler, method) {
  const init = method === "POST" ? { method, body, headers: { "Content-Type": "application/json" } } : { method };
  const response = await handler(new NextRequest("http://localhost/api/posts/42?limit=10", init), { params: Promise.resolve({ id: "42" }) });
  assert.equal(response.status, 200);
  await response.text();
}

/** The time of one call in µs. */
async function measure(kind, method) {
  const started = performance.now();
  for (let i = 0; i < BATCH; i++) await call(routes[kind][method], method);
  return ((performance.now() - started) * 1000) / BATCH;
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
for (const method of ["GET", "POST"]) {
  const times = { plain: [], bridge: [] };
  for (let round = -10; round < 40; round++) {
    for (const kind of round % 2 ? ["plain", "bridge"] : ["bridge", "plain"]) {
      const time = await measure(kind, method);
      if (round >= 0) times[kind].push(time); // the code is compiled by then
    }
  }
  const added = median(times.plain.map((time, round) => times.bridge[round] - time));
  console.log(`| ts ${method} | ${median(times.plain).toFixed(1)} µs | ${median(times.bridge).toFixed(1)} µs | ${added.toFixed(1)} µs |`);
}
