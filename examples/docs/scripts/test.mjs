// Runs the examples of the docs. The same callers and tests run against the routes in Go and in
// TypeScript: apps/go is shared/ + go/, and apps/ts is shared/ + ts/.
// In apps/ts, the server client calls the routes without HTTP.
// apps/ts runs with `next start`, and apps/go from its standalone build, in another folder and without Go.
//
// The tests of docs/guide/testing.md run too: `go test` for the routes in Go, and Vitest.
//
//   pnpm test [go] [ts]
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = join(import.meta.dirname, "..");
const bin = (name) => join(root, "node_modules/.bin", name);
/** What builds leave behind. It makes the next run faster. */
const kept = [".next", ".next-bridge"];

/** From docs/guide/testing.md, because Go does not accept the path of a folder such as [id]. */
const testGoRoutes = `find app -name '*_test.go' -exec dirname {} \\; | sort -u |
  while read -r folder; do (cd "$folder" && go test *.go) || exit 1; done`;

const servers = new Set();
const temporary = realpathSync(mkdtempSync(join(tmpdir(), "next-bridge-docs-")));
process.on("exit", () => rmSync(temporary, { recursive: true, force: true }));

function start(command, args, options) {
  const child = spawn(["go", "sh", process.execPath].includes(command) ? command : bin(command), args, { stdio: "inherit", ...options });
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
  // From docs/guide/openapi.md, so that the page with Scalar loads nothing from another server.
  mkdirSync(join(app, "public"));
  cpSync(join(root, "node_modules/@scalar/api-reference/dist/browser/standalone.js"), join(app, "public/scalar.js"));
  return app;
}

/** Copies what a server needs, as in docs/guide/deployment.md. Returns the folder with server.js. */
function copyStandalone(app) {
  const target = join(temporary, "standalone");
  cpSync(join(app, ".next/standalone"), target, { recursive: true, verbatimSymlinks: true });
  // The app is in a workspace, so server.js is not at the top.
  const folder = join(target, relative(join(root, "../.."), app));
  cpSync(join(app, ".next/static"), join(folder, ".next/static"), { recursive: true });
  cpSync(join(app, "public"), join(folder, "public"), { recursive: true });
  return folder;
}

async function test(runtime) {
  const standalone = runtime === "go";
  const cwd = assemble(runtime);
  const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1", NEXT_BRIDGE_URL: "", DOCS_OUTPUT: standalone ? "standalone" : "" };
  // There is no openapi.json yet, although a route imports it.
  // pnpm only links the command `next-go-bridge` if the package was built before the installation, which CI does not do.
  await run(process.execPath, [join(root, "node_modules/next-go-bridge/dist/cli/index.js"), "openapi"], { cwd, env });
  // This also checks the types.
  await run("next", ["build"], { cwd, env });
  if (runtime === "go") {
    await run("go", ["test", "./internal/..."], { cwd, env });
    await run("sh", ["-c", testGoRoutes], { cwd, env });
  }
  await run("vitest", ["run"], { cwd, env });

  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  // For tests/tokens.spec.ts, which waits until these are over.
  const lifetimes = { DOCS_ACCESS_SECONDS: "3", DOCS_GRACE_SECONDS: "3" };
  // In a process group, so that stopping it also stops the processes that Next starts.
  let server;
  if (standalone) {
    // An empty PATH, so that nothing can use Go.
    const serverEnv = { NODE_ENV: "production", PATH: "", TMPDIR: tmpdir(), HOSTNAME: "127.0.0.1", PORT: String(port), ...lifetimes };
    server = start(process.execPath, ["server.js"], { cwd: copyStandalone(cwd), env: serverEnv, detached: true });
  } else {
    server = start("next", ["start", "-p", String(port), "-H", "127.0.0.1"], { cwd, env: { ...env, ...lifetimes }, detached: true });
  }
  servers.add(server);
  for (const deadline = Date.now() + 60_000; !(await fetch(url).then(({ ok }) => ok, () => false)); await sleep(200)) {
    if (server.exitCode !== null || Date.now() > deadline) throw new Error("the server did not start");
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
