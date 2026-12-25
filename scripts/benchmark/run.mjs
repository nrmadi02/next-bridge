// Measures what next-bridge adds to a request, compared with a plain Route Handler that does the same work:
//
//   pnpm benchmark
//
// The app is new, with the packed package, and runs as a standalone build. Each pair of routes reads the same
// input, checks it with the same library and rules, and sends the same JSON. The rounds alternate between the
// routes, so that a change in the speed of the machine affects all of them. Close other programs first.
//
// The time of a request through Next.js changes more from round to round than next-bridge adds. So the
// handlers are also measured without HTTP, in Go by packages/next-bridge/go/bench_test.go.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { Agent, request } from "node:http";
import { createServer } from "node:net";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createApp, userEnv } from "../docker/app.mjs";

const ROUNDS = 9;
const ROUND_MS = 400;
const BUSY = 32;

const temporary = realpathSync(mkdtempSync(join(tmpdir(), "next-bridge-benchmark-")));
let server;
const stop = () => {
  try {
    if (server) process.kill(-server.pid, "SIGKILL"); // with the Go program
  } catch {}
  rmSync(temporary, { recursive: true, force: true, maxRetries: 5 });
};
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => (stop(), process.exit(1)));

const run = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    // Not to stdout, which only has the results.
    const child = spawn(command, args, { stdio: ["ignore", 2, 2], ...options });
    child.on("error", reject).on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${command} ${args.join(" ")} failed`))));
  });

const freePort = () =>
  new Promise((resolve) => {
    const socket = createServer().listen(0, "127.0.0.1", () => {
      const { port } = socket.address();
      socket.close(() => resolve(port));
    });
  });

const body = JSON.stringify({ title: "A new post", email: "ann@example.com", count: 42, tags: ["go", "web", "next"] });
const calls = {
  GET: { method: "GET", path: "/42?limit=10", expected: { id: "42", limit: 10 } },
  POST: { method: "POST", path: "/42", body, expected: { id: "42", ...JSON.parse(body) } },
};

function send(port, agent, { method, path, body, expected }, base) {
  return new Promise((resolve, reject) => {
    const headers = body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {};
    const started = process.hrtime.bigint();
    request({ host: "127.0.0.1", port, agent, method, path: base + path, headers }, (response) => {
      let text = "";
      response.setEncoding("utf8").on("data", (chunk) => (text += chunk)).on("error", reject);
      response.on("end", () => {
        const time = Number(process.hrtime.bigint() - started) / 1000;
        if (response.statusCode === 200 && text.length === JSON.stringify(expected).length) resolve(time);
        else reject(new Error(`${method} ${base}: ${response.statusCode} ${text}`));
      });
    })
      .on("error", reject)
      .end(body);
  });
}

/** Sends requests for some time, `connections` at once. Returns the time of each in µs, and the rate per second. */
async function load(port, call, base, connections, duration = ROUND_MS) {
  const agent = new Agent({ keepAlive: true, maxSockets: connections });
  const times = [];
  const started = performance.now();
  await Promise.all(
    Array.from({ length: connections }, async () => {
      while (performance.now() - started < duration) times.push(await send(port, agent, call, base));
    }),
  );
  const seconds = (performance.now() - started) / 1000;
  agent.destroy();
  return { times, rate: times.length / seconds };
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const range = (values, digits = 0) => `${Math.min(...values).toFixed(digits)} to ${Math.max(...values).toFixed(digits)}`;

try {
  const app = await createApp(temporary, run);
  cpSync(join(import.meta.dirname, "template"), app, { recursive: true });
  const env = userEnv(temporary);
  await run("npm", ["run", "build"], { cwd: app, env });
  const port = await freePort();
  server = spawn(process.execPath, [".next/standalone/server.js"], {
    cwd: app,
    env: { ...env, HOSTNAME: "127.0.0.1", PORT: String(port) },
    stdio: ["ignore", 2, 2],
    detached: true,
  });
  for (const deadline = Date.now() + 30_000; ; await sleep(200)) {
    if (await fetch(`http://127.0.0.1:${port}/client`).then((response) => response.ok, () => false)) break;
    assert.ok(Date.now() < deadline, "the app did not start");
  }

  console.log(`${cpus()[0].model}, ${cpus().length} cores, ${process.platform} ${process.arch}, Node.js ${process.version}\n`);
  console.log("Through HTTP");
  const pairs = ["go", "ts"].flatMap((runtime) => Object.keys(calls).map((method) => ({ runtime, method })));
  const results = new Map();
  const routes = pairs.flatMap(({ runtime, method }) => ["plain", "bridge"].map((kind) => ({ key: `${runtime} ${method} ${kind}`, base: `/api/${runtime}/${kind}`, call: calls[method] })));
  for (const { key, base, call } of routes) {
    results.set(key, { p50: [], p99: [], rate: [] });
    await load(port, call, base, BUSY, 1500); // until the code is compiled
  }
  for (let round = 0; round < ROUNDS; round++) {
    // The other order in every second round, so that no route always follows the same one.
    for (const { key, base, call } of round % 2 ? routes.toReversed() : routes) {
      const quiet = await load(port, call, base, 1);
      const sorted = quiet.times.sort((a, b) => a - b);
      const result = results.get(key);
      result.p50.push(sorted[Math.floor(sorted.length / 2)]);
      result.p99.push(sorted[Math.floor(sorted.length * 0.99)]);
      result.rate.push((await load(port, call, base, BUSY)).rate);
    }
  }

  console.log(`${ROUNDS} rounds of ${ROUND_MS} ms. The median of the rounds, and the lowest and highest in brackets.\n`);
  console.log(`| Route | Time, one at a time (µs) | 99th percentile (µs) | Requests per second, ${BUSY} at once |\n|---|---|---|---|`);
  for (const [key, { p50, p99, rate }] of results) {
    console.log(`| ${key} | ${median(p50).toFixed(0)} (${range(p50)}) | ${median(p99).toFixed(0)} | ${median(rate).toFixed(0)} (${range(rate)}) |`);
  }
  console.log("\n| next-bridge adds | Time, one at a time | Requests per second | Time per request at full load |\n|---|---|---|---|");
  for (const { runtime, method } of pairs) {
    const [plain, bridge] = ["plain", "bridge"].map((kind) => results.get(`${runtime} ${method} ${kind}`));
    const difference = (measure) => median(plain[measure].map((value, round) => bridge[measure][round] - value));
    const busy = median(plain.rate.map((value, round) => 1e6 / bridge.rate[round] - 1e6 / value));
    const percent = (100 * difference("rate")) / median(plain.rate);
    console.log(`| ${runtime} ${method} | ${difference("p50").toFixed(0)} µs | ${percent.toFixed(1)} % | ${busy.toFixed(1)} µs |`);
  }

  process.kill(-server.pid, "SIGKILL");
  server = undefined;
  const show = { stdio: ["ignore", "inherit", 2] };
  console.log("\nWithout HTTP, TypeScript\n\n| Handler | Plain | next-bridge | Added |\n|---|---|---|---|");
  const handlers = ["--conditions=react-server", "--disable-warning=ExperimentalWarning", join(import.meta.dirname, "handlers.mjs")];
  await run(process.execPath, handlers, { cwd: app, env: { ...env, NODE_ENV: "production" }, ...show });
  console.log("\nWithout HTTP, Go\n");
  const go = ["test", "-run", "^$", "-bench", ".", "-benchmem", "-count", "5"];
  await run("go", go, { cwd: join(import.meta.dirname, "../../packages/next-bridge/go"), ...show });
} finally {
  stop();
}
