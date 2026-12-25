// Installs the packed package in a new Next.js app and uses it like a new user would:
//
//   pnpm test:fresh-app [npm] [pnpm] [yarn] [yarn4] [bun] [--keep]
//
// Without a package manager, it tests all of them. The apps are in a temporary folder, which is deleted
// at the end, unless the test fails or --keep is given.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { closeSync, cpSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const here = import.meta.dirname;
const repo = join(here, "../..");
const demo = JSON.parse(readFileSync(join(repo, "examples/demo/package.json"), "utf8"));

/**
 * `exec` runs a command of an installed package, and `script` a script of package.json. A `tool` is
 * installed from npm for the test, so that its version does not depend on the machine.
 */
const PACKAGE_MANAGERS = {
  npm: { create: ["npx", "--yes"], add: ["npm", "install"], exec: ["npx"], script: ["npm", "run"], beforeOptions: ["--"] },
  pnpm: { create: ["pnpm", "dlx"], add: ["pnpm", "add"], exec: ["pnpm", "exec"], script: ["pnpm", "run"] },
  yarn: { tool: "yarn@1.22.22", create: ["npx", "--yes"], add: ["yarn", "add"], exec: ["yarn"], script: ["yarn", "run"] },
  yarn4: { tool: "@yarnpkg/cli-dist@4.19.0", use: "yarn", plugAndPlay: true, create: ["npx", "--yes"], add: ["yarn", "add"], exec: ["yarn"], script: ["yarn", "run"] },
  bun: { tool: "bun@1.4.0", create: ["bunx"], add: ["bun", "add"], exec: ["bunx"], script: ["bun", "run"] },
};
/** More would slow each other down, and the time until the types change is measured. */
const AT_THE_SAME_TIME = 3;

const COMMAND_TIMEOUT = 5 * 60_000;
/** How often to change the Go struct. */
const CHANGES = 10;
/** The goal in milliseconds. A CI machine is slow and shared, so there it only applies to the median. */
const TYPES_LIMIT = 1_000;
/**
 * How often to measure before the test fails. Something else on a CI machine can slow down one round,
 * but code that is too slow misses the goal in every round.
 */
const ROUNDS = process.env.CI ? 3 : 1;

const args = process.argv.slice(2);
const keep = args.includes("--keep");
const selected = args.filter((arg) => arg !== "--keep");
const unknown = selected.filter((arg) => !Object.hasOwn(PACKAGE_MANAGERS, arg));
if (unknown.length > 0) {
  console.error(`Unknown argument: ${unknown.join(" ")}\nUsage: pnpm test:fresh-app ${Object.keys(PACKAGE_MANAGERS).map((name) => `[${name}]`).join(" ")} [--keep]`);
  process.exit(2);
}

// The real path, because the go command and `ps` show that one.
const temporary = realpathSync(mkdtempSync(join(tmpdir(), "next-bridge-fresh-app-")));

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

/** The environment of a user's terminal, not of a script that pnpm started in this repo. */
function userEnv() {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(npm_|PNPM_SCRIPT|PNPM_PACKAGE_NAME$|INIT_CWD$|NODE_ENV$|NODE_PATH$|PORT$|NEXT_BRIDGE_|GOPACKAGESDRIVER$|GOMODCACHE$)/.test(name)) continue;
    env[name] = value;
  }
  return {
    ...env,
    PATH: env.PATH.split(delimiter).filter((folder) => !/[\\/](node_modules[\\/]\.bin|node-gyp-bin)$/.test(folder)).join(delimiter),
    NEXT_TELEMETRY_DISABLED: "1",
    YARN_ENABLE_TELEMETRY: "0",
    // In CI, Yarn 4 would not let create-next-app write the lockfile.
    YARN_ENABLE_IMMUTABLE_INSTALLS: "false",
    // create-next-app saves its options here, instead of in the home folder.
    NEXT_PRIVATE_TEST_CONFIG_DIR: join(temporary, "preferences"),
    // The commits must not depend on, or ask for, anything of the user.
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
}

/**
 * A GOPROXY that forwards to the normal one, and records what is asked for. The Go SDK is not
 * published, so a request for it is a mistake, and would fail for users.
 */
async function startGoProxy() {
  const { stdout } = spawnSync("go", ["env", "GOPROXY"], { encoding: "utf8" });
  const upstream = /https?:\/\/[^,|\s]+/.exec(stdout ?? "")?.[0].replace(/\/$/, "") ?? "https://proxy.golang.org";
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    if (request.url.includes("/next-bridge/")) response.writeHead(404).end();
    else response.writeHead(302, { location: upstream + request.url }).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => server.close() };
}

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

// ---------------------------------------------------------------------------
// Processes
// ---------------------------------------------------------------------------

const children = new Set();

/** In a process group of its own, so that `killAll` reaches everything that it starts. */
function start(command, args, { cwd, env, log }) {
  const output = openSync(log, "a");
  const child = spawn(command, args, { cwd, env, detached: true, stdio: ["ignore", output, output] });
  closeSync(output);
  children.add(child);
  child.exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      children.delete(child);
      resolve(signal ?? code);
    });
  });
  child.exited.catch(() => children.delete(child));
  return child;
}

function killGroup({ pid }) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // It has ended.
  }
}

const killAll = () => children.forEach(killGroup);

function processes() {
  const { stdout } = spawnSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,args="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return stdout.trim().split("\n").map((line) => {
    const [, pid, ppid, command] = /^\s*(\d+)\s+(\d+)\s*(.*)$/.exec(line);
    return { pid: Number(pid), ppid: Number(ppid), command };
  });
}

function descendants(parent, all = processes()) {
  return all.filter(({ ppid }) => ppid === parent).flatMap((child) => [child, ...descendants(child.pid, all)]);
}

// ---------------------------------------------------------------------------
// The test
// ---------------------------------------------------------------------------

/** Fails with the end of the log, which is all that there is to see in CI. */
class StepError extends Error {
  constructor(message, log) {
    const lines = readFileSync(log, "utf8").trimEnd().split("\n");
    super([message, `--- ${log}${lines.length > 150 ? " (last 150 lines)" : ""}`, ...lines.slice(-150), "---"].join("\n"));
  }
}

async function testApp(name, tarball) {
  const manager = PACKAGE_MANAGERS[name];
  const folder = join(temporary, name);
  const app = join(folder, "app");
  const logs = join(folder, "logs");
  const tool = join(folder, "tool");
  mkdirSync(logs, { recursive: true });
  const proxy = await startGoProxy();
  const env = { ...userEnv(), GOPROXY: `${proxy.url},off`, GONOPROXY: "none" };
  if (manager.tool) env.PATH = join(tool, "node_modules/.bin") + delimiter + env.PATH;
  const say = (text) => console.log(`[${name}] ${text}`);
  const bin = (command) => join(app, "node_modules/.bin", command);
  const types = () => readFileSync(join(app, ".next-bridge/generated/types.d.ts"), "utf8");
  const goRoute = join(app, "app/api/go/people/[id]/route.go");

  let steps = 0;
  const newLog = (title) => join(logs, `${String(++steps).padStart(2, "0")}-${title.replace(/[^a-z0-9]+/gi, "-")}.log`);

  /** Runs a command to its end, and returns its output. */
  async function run(title, command, args, { cwd = app, fails = false } = {}) {
    const started = Date.now();
    const log = newLog(title);
    const child = start(command, args, { cwd, env, log });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child);
    }, COMMAND_TIMEOUT);
    const result = await child.exited.finally(() => clearTimeout(timer));
    if (timedOut) throw new StepError(`${title}: stopped after ${COMMAND_TIMEOUT / 1000} s`, log);
    if ((result !== 0) !== fails) throw new StepError(`${title}: ${fails ? "should have failed" : `failed (${result})`}`, log);
    say(`${title}: ${((Date.now() - started) / 1000).toFixed(1)} s`);
    return readFileSync(log, "utf8");
  }

  /** Like `run`, for a command that the package manager runs. */
  const runWith = (title, [command, ...args], ...rest) => run(title, command, args, ...rest);

  const git = (...args) => {
    const { status, stdout, stderr } = spawnSync("git", args, { cwd: app, env, encoding: "utf8" });
    assert.equal(status, 0, `git ${args.join(" ")} failed:\n${stderr}`);
    return stdout;
  };
  const commit = () => {
    git("add", "--all");
    git("commit", "--quiet", "--message", "Test");
  };
  const assertUnchanged = (after) => assert.equal(git("status", "--porcelain") + git("diff"), "", `${after} changed files of the app`);

  /** The next command finds no Go modules, like on a new machine. */
  const emptyModuleCache = () => {
    env.GOMODCACHE = join(folder, `go-modules-${steps + 1}`);
  };
  /** Removes what Git ignores, except for node_modules, like in a new clone. */
  const cleanClone = () => {
    for (const path of [".next", ".next-bridge", "next-env.d.ts", "tsconfig.tsbuildinfo"]) rmSync(join(app, path), { recursive: true, force: true });
    emptyModuleCache();
  };

  /** Calls the routes from a Server Component and from the client for the browser. */
  async function callRoutes(mode, url) {
    const response = await fetch(`${url}/server`, { signal: AbortSignal.timeout(60_000) });
    const html = await response.text();
    assert.equal(response.status, 200, html);
    assert.ok(html.includes("Go got a b, TypeScript got a b, the streams got 6"), `the page has no result of the calls:\n${html}`);
    await run(`${mode}: call with api.client`, process.execPath, ["--disable-warning=ExperimentalWarning", join(here, "call-client.mjs"), url]);
  }

  /**
   * `next dev` runs in a terminal: the user starts the script, and Ctrl+C reaches all of its processes.
   * `next start` runs as a service, where only the process itself gets a signal, and has to stop the others.
   */
  async function withServer(mode, action) {
    const started = Date.now();
    const log = newLog(`next ${mode}`);
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const [command, ...args] = mode === "dev" ? [...manager.script, "dev", ...(manager.beforeOptions ?? [])] : [bin("next"), mode];
    const server = start(command, [...args, "-p", String(port), "-H", "127.0.0.1"], { cwd: app, env, log });
    try {
      while (!(await fetch(`${url}/client`, { signal: AbortSignal.timeout(60_000) }).then(({ ok }) => ok, () => false))) {
        if (!children.has(server) || Date.now() - started > COMMAND_TIMEOUT) throw new Error("the server did not start");
        await sleep(100);
      }
      say(`next ${mode}: ready after ${((Date.now() - started) / 1000).toFixed(1)} s`);
      await action(url);
      assert.ok(children.has(server), "the server stopped by itself");

      const others = descendants(server.pid);
      if (mode === "dev") process.kill(-server.pid, "SIGINT");
      else process.kill(server.pid, "SIGTERM");
      const deadline = Date.now() + 15_000;
      for (;;) {
        const left = processes().filter(
          ({ pid, command }) =>
            pid === server.pid || others.some((other) => other.pid === pid && other.command === command) || command.includes(`${app}/`),
        );
        if (left.length === 0) break;
        if (Date.now() > deadline) {
          throw new Error(`these processes were left behind:\n${left.map(({ pid, command }) => `${pid} ${command}`).join("\n")}`);
        }
        await sleep(100);
      }
      say(`next ${mode}: stopped, with its ${others.length} child processes`);
    } catch (error) {
      throw new StepError(`next ${mode}: ${error.message}`, log);
    } finally {
      killGroup(server);
    }
  }

  /** Changes the struct, and waits until it is in the generated types. Returns the milliseconds. */
  async function changeStruct(source, expected, atomic) {
    const started = performance.now();
    if (atomic) {
      // Many editors save a file like this.
      writeFileSync(`${goRoute}~`, source);
      renameSync(`${goRoute}~`, goRoute);
    } else {
      writeFileSync(goRoute, source);
    }
    while (!types().includes(expected)) {
      if (performance.now() - started > 30_000) throw new Error(`a change of the Go struct did not reach types.d.ts in 30 s:\n${types()}`);
      await sleep(2);
    }
    return performance.now() - started;
  }

  async function measureTypes(source, round = 1) {
    const times = [];
    for (let index = 0; index < CHANGES; index++) {
      const field = `\tField${index} int \`json:"field${index}"\`\n}\n\nfunc getById`;
      times.push(await changeStruct(source.replace("}\n\nfunc getById", field), `field${index}: `, index % 2 === 1));
      await sleep(300);
    }
    times.sort((a, b) => a - b);
    const median = (times[(CHANGES >> 1) - 1] + times[CHANGES >> 1]) / 2;
    const worst = times.at(-1);
    say(`Go struct to TypeScript type, ${CHANGES} changes: median ${Math.round(median)} ms, worst ${Math.round(worst)} ms`);
    const measured = process.env.CI ? median : worst;
    if (measured >= TYPES_LIMIT && round < ROUNDS) return measureTypes(source, round + 1);
    assert.ok(measured < TYPES_LIMIT, `a change of the Go struct took ${Math.round(measured)} ms to reach types.d.ts, more than ${TYPES_LIMIT} ms`);
  }

  try {
    if (manager.tool) await run(`install ${manager.tool}`, "npm", ["install", "--prefix", tool, manager.tool], { cwd: folder });
    // `--yes` takes the defaults that Next.js recommends.
    const version = demo.dependencies.next;
    const options = ["app", "--yes", `--use-${manager.use ?? name}`, "--no-agent-feedback"];
    await runWith("create-next-app", [...manager.create, `create-next-app@${version}`, ...options], { cwd: folder });
    await runWith("install next-bridge", [...manager.add, `next-go-bridge@file:${tarball}`, `zod@${demo.dependencies.zod}`]);
    const init = [...manager.exec, "next-go-bridge", "init"];
    if (manager.plugAndPlay) {
      const output = await runWith("init with Plug'n'Play", init, { fails: true });
      assert.ok(output.includes('Add "nodeLinker: node-modules"'), `init did not say how to turn off Plug'n'Play:\n${output}`);
      writeFileSync(join(app, ".yarnrc.yml"), "nodeLinker: node-modules\n");
      await run("yarn install", "yarn", ["install"]);
    }
    if (git("status", "--porcelain")) commit();

    emptyModuleCache();
    await runWith("init", init);
    commit();
    await runWith("init again", init);
    assertUnchanged("The second init");

    cpSync(join(here, "template"), app, { recursive: true });
    commit();

    // Without a build, `tsc` needs `next typegen` for types such as LayoutProps. It also loads
    // next.config, which generates the types of the routes.
    cleanClone();
    await run("next typegen", bin("next"), ["typegen"]);
    await run("tsc", bin("tsc"), ["--noEmit"]);

    cleanClone();
    await runWith("next build", [...manager.script, "build"]);
    await run("tsc after the build", bin("tsc"), ["--noEmit"]);
    await run("eslint for the generated files", bin("eslint"), [".next-bridge/generated", "--max-warnings", "0"]);
    await withServer("start", (url) => callRoutes("next start", url));

    cleanClone();
    await withServer("dev", async (url) => {
      await callRoutes("next dev", url);
      const source = readFileSync(goRoute, "utf8");
      await measureTypes(source);

      await changeStruct(source.replace('json:"name"', 'json:"fullName"'), "fullName: ");
      const errors = await run("tsc after a field was renamed", bin("tsc"), ["--noEmit"], { fails: true });
      for (const page of ["app/server/page.tsx", "app/client/page.tsx"]) {
        assert.ok(errors.split("\n").some((line) => line.startsWith(page) && line.includes("'name' does not exist")), `tsc reported no error in ${page}:\n${errors}`);
      }
      await changeStruct(source, " name: ");
      await run("tsc after it was changed back", bin("tsc"), ["--noEmit"]);
    });
    assertUnchanged("Building and running the app");
    await runWith("init at the end", init);
    assertUnchanged("The last init");

    // The way to TypeScript is different with every package manager. There are no generated types yet.
    cleanClone();
    await runWith("openapi", [...manager.exec, "next-go-bridge", "openapi"]);
    const { paths, components } = JSON.parse(readFileSync(join(app, "openapi.json"), "utf8"));
    assert.deepEqual(Object.keys(paths), ["/api/go/count", "/api/go/people/{id}", "/api/ts/count", "/api/ts/people/{id}"]);
    const nameOf = (runtime) => {
      const { schema } = paths[`/api/${runtime}/people/{id}`].get.responses["2XX"].content["application/json"];
      return (schema.$ref ? components.schemas[schema.$ref.split("/").at(-1)] : schema).properties.name;
    };
    assert.deepEqual([nameOf("go"), nameOf("ts")], [{ type: "string" }, { type: "string" }]);

    assert.ok(proxy.requests.length > 0, "no Go module was downloaded, so the module cache was not empty");
    const wrong = proxy.requests.filter((path) => path.includes("next-bridge"));
    assert.deepEqual(wrong, [], "the Go SDK was requested from the module proxy");
  } finally {
    proxy.close();
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function cleanUp() {
  // Go makes the files in the module cache read-only.
  spawnSync("chmod", ["-R", "u+w", temporary]);
  rmSync(temporary, { recursive: true, force: true, maxRetries: 5 });
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    killAll();
    cleanUp();
    process.exit(1);
  });
}

const started = Date.now();
let failed = false;
try {
  for (const args of [["build"], ["pack", "--pack-destination", temporary]]) {
    const { status, stdout, stderr } = spawnSync("pnpm", args, { cwd: join(repo, "packages/next-bridge"), encoding: "utf8" });
    if (status !== 0) throw new Error(`pnpm ${args[0]} failed:\n${stdout}${stderr}`);
  }
  const { version } = JSON.parse(readFileSync(join(repo, "packages/next-bridge/package.json"), "utf8"));
  const tarball = join(temporary, `next-go-bridge-${version}.tgz`);

  const names = selected.length > 0 ? [...new Set(selected)] : Object.keys(PACKAGE_MANAGERS);
  const queue = names.values();
  const testNext = async () => {
    for (const name of queue) {
      try {
        await testApp(name, tarball);
      } catch (error) {
        failed = true;
        console.error(`\n[${name}] FAILED: ${error instanceof StepError ? error.message : error.stack}`);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_THE_SAME_TIME }, testNext));
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  killAll();
}
if (failed || keep) console.log(`\nThe apps and all logs are in ${temporary}`);
else cleanUp();
console.log(`${failed ? "Failed" : "Passed"} after ${Math.round((Date.now() - started) / 1000)} s`);
process.exit(failed ? 1 : 0);
