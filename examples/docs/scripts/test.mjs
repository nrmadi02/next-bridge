// Runs the examples of the docs. The same callers and tests run against the routes in Go and in
// TypeScript: apps/go is shared/ + go/, and apps/ts is shared/ + ts/.
// In apps/ts, the server client calls the routes without HTTP.
//
//   pnpm test [go] [ts]
import { spawn } from "node:child_process";
import { cpSync, existsSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = join(import.meta.dirname, "..");
const bin = (name) => join(root, "node_modules/.bin", name);
/** What builds leave behind. It makes the next run faster. */
const kept = [".next", ".next-bridge"];

const servers = new Set();

function start(command, args, options) {
  const child = spawn(bin(command), args, { stdio: "inherit", ...options });
  child.exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? signal));
  });
  return child;
}

async function run(command, args, options) {
  const code = await start(command, args, options).exited;
  if (code !== 0) throw new Error(`${command} ${args.join(" ")} failed (${code})`);
}

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

function assemble(runtime) {
  const app = join(root, "apps", runtime);
  if (existsSync(app)) {
    for (const name of readdirSync(app)) if (!kept.includes(name)) rmSync(join(app, name), { recursive: true });
  }
  // The keys contain the port of the server, which can be the same as in an earlier run.
  rmSync(join(app, ".next/cache/fetch-cache"), { recursive: true, force: true });
  for (const folder of ["shared", runtime]) cpSync(join(root, folder), app, { recursive: true });
  return app;
}

async function test(runtime) {
  const cwd = assemble(runtime);
  const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1", NEXT_BRIDGE_URL: "" };
  // This also checks the types.
  await run("next", ["build"], { cwd, env });

  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  // In a process group, so that stopping it also stops the processes that Next starts.
  const server = start("next", ["start", "-p", String(port), "-H", "127.0.0.1"], { cwd, env, detached: true });
  servers.add(server);
  for (const deadline = Date.now() + 60_000; !(await fetch(url).then(({ ok }) => ok, () => false)); await sleep(200)) {
    if (server.exitCode !== null || Date.now() > deadline) throw new Error("next start did not start");
  }
  await run("playwright", ["test"], { cwd: root, env: { ...env, DOCS_URL: url, DOCS_RUNTIME: runtime } });
}

function stopServers() {
  for (const { pid, exitCode, signalCode } of servers) {
    if (exitCode === null && signalCode === null) process.kill(-pid, "SIGTERM");
  }
  servers.clear();
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    stopServers();
    process.exit(1);
  });
}

const args = process.argv.slice(2);
let failed = false;
for (const runtime of args.length > 0 ? args : ["go", "ts"]) {
  console.log(`\n=== ${runtime}`);
  try {
    await test(runtime);
  } catch (error) {
    failed = true;
    console.error(error);
  } finally {
    stopServers();
  }
}
console.log(failed ? "\nFailed." : "\nPassed.");
process.exit(failed ? 1 : 0);
