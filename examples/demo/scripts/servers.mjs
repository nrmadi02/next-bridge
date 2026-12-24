// Starts the demo with `next dev` and with `next build` + `next start`, on free ports.
import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export const root = join(import.meta.dirname, "..");
const bin = (name) => join(root, "node_modules/.bin", name);
const logs = join(root, ".next/test-logs");

/** Runs a command to its end. Rejects if it fails. */
export function run(name, command, args, env = {}, stdio = "inherit") {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(command.includes("/") || command === "go" || command === "node" ? command : bin(command), args, {
      cwd: root,
      env: { ...process.env, ...env },
      stdio,
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      console.log(`[${name}] exit code ${code} after ${((Date.now() - started) / 1000).toFixed(1)} s`);
      if (code === 0) resolve();
      else reject(new Error(`${name} failed`));
    });
  });
}

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const children = [];

/**
 * `mode` is "dev", "prod", or "cached", which is "prod" with `cacheComponents`. Returns the URL.
 * The output goes to .next/test-logs.
 */
export async function startServer(mode) {
  // Folders of their own, so a `pnpm dev` that is already running is not disturbed.
  const env = {
    DEMO_DIST_DIR: `.next/test-${mode}`,
    DEMO_DATA_DIR: `.data/test-${mode}`,
    DEMO_TSCONFIG: `.next/tsconfig.test-${mode}.json`,
    DEMO_CACHE_COMPONENTS: mode === "cached" ? "1" : "",
    // The tests look for uploads that Go has not removed. See temporaryFolder in tests/contract/servers.ts.
    TMPDIR: join(root, `.next/test-tmp-${mode}`),
    // For tests/contract/transport.test.ts: the calls to run, and the requests that arrive.
    DEMO_CASES_DIR: join(root, `.next/test-cases-${mode}`),
    DEMO_REQUEST_LOG: join(root, `.next/test-cases-${mode}/requests.log`),
    // For tests/openapi/exchanges.test.ts: the requests to /api and their responses.
    DEMO_EXCHANGES: join(root, `.next/test-cases-${mode}/exchanges.jsonl`),
  };
  rmSync(env.DEMO_CASES_DIR, { recursive: true, force: true });
  mkdirSync(env.DEMO_CASES_DIR, { recursive: true });
  rmSync(env.TMPDIR, { recursive: true, force: true });
  mkdirSync(env.TMPDIR, { recursive: true });
  rmSync(join(root, env.DEMO_DATA_DIR), { recursive: true, force: true });
  mkdirSync(logs, { recursive: true });
  const include = ["../next-env.d.ts", "../*.ts", "../app", "../lib", "../.next-bridge/generated"];
  writeFileSync(join(root, env.DEMO_TSCONFIG), JSON.stringify({ extends: "../tsconfig.json", include }));
  if (mode !== "dev") {
    const buildLog = join(logs, `${mode}-build.log`);
    const file = openSync(buildLog, "w");
    await run(`next build, ${mode}`, "next", ["build"], env, ["ignore", file, file]).catch((error) => {
      console.error(readFileSync(buildLog, "utf8"));
      throw error;
    });
  }

  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const log = join(logs, `${mode}.log`);
  const output = openSync(log, "w");
  const preload = ["log-requests", "record-exchanges"]
    .map((name) => `--import=${pathToFileURL(join(root, `scripts/${name}.mjs`))}`)
    .join(" ");
  const child = spawn(bin("next"), [mode === "dev" ? "dev" : "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: root,
    env: { ...process.env, ...env, PORT: String(port), NEXT_BRIDGE_URL: "", NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} ${preload}` },
    stdio: ["ignore", output, output],
    detached: true, // a process group, so stopping it also stops the processes that Next starts
  });
  children.push(child);
  for (const deadline = Date.now() + 60_000; ; await sleep(200)) {
    if (child.exitCode !== null || Date.now() > deadline) {
      throw new Error(`next ${mode} did not start:\n${readFileSync(log, "utf8")}`);
    }
    if (await fetch(url).then((response) => response.ok, () => false)) break;
  }
  console.log(`[next ${mode}] ${url}, process ${child.pid}`);
  return url;
}

export async function stopServers() {
  await Promise.all(
    children.splice(0).map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = new Promise((resolve) => child.once("exit", resolve));
      process.kill(-child.pid, "SIGTERM");
      await Promise.race([exited, sleep(10_000)]);
      if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, "SIGKILL");
    }),
  );
}
