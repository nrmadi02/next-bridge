// Builds the image of docs/guide/deployment.md, and calls the app in it through nginx, and through Caddy with HTTPS:
//
//   pnpm test:docker [debian] [alpine]
//
// Without an argument, it tests both. The app is new, with the packed package. It needs Docker, npm, Go, and
// the Chromium of Playwright in examples/demo. At the end, also after an error, it deletes the containers,
// images, and networks that have its label. The images that Docker downloaded and the build cache stay,
// because other builds may use them.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createApp, TARBALL } from "./app.mjs";
import { caddyfile, docker as docs, DOCKERFILES, withTarball } from "./dockerfile.mjs";

const NGINX = "nginx:1.30";
const CADDY = "caddy:2.11";
const MINUTE = 60_000;

const args = process.argv.slice(2);
const unknown = args.filter((arg) => !Object.hasOwn(DOCKERFILES, arg));
if (unknown.length > 0) {
  console.error(`Unknown argument: ${unknown.join(" ")}\nUsage: pnpm test:docker [debian] [alpine]`);
  process.exit(2);
}
const systems = args.length > 0 ? [...new Set(args)] : Object.keys(DOCKERFILES);

// Before anything slow.
const info = spawnSync("docker", ["info"], { encoding: "utf8", timeout: MINUTE });
if (info.status !== 0) {
  const reason = info.error?.code === "ENOENT" ? "there is no docker command" : info.error?.message || info.stderr.trim() || info.stdout.trim();
  console.error(`This test needs a running Docker, but "docker info" failed: ${reason}\nNothing was tested.`);
  process.exit(1);
}

const id = `next-bridge-test-${randomBytes(4).toString("hex")}`;
const label = `next-bridge-test=${id}`;
const temporary = realpathSync(mkdtempSync(join(tmpdir(), "next-bridge-docker-")));
const children = new Set();

/** Runs a command to its end. Its output is shown, or returned with `quiet`. */
async function run(command, args, { quiet = false, timeout = 5 * MINUTE, ...options } = {}) {
  const title = `${command} ${args.join(" ")}`;
  if (!quiet) console.log(`$ ${title}`);
  const child = spawn(command, args, { stdio: ["ignore", quiet ? "pipe" : "inherit", quiet ? "pipe" : "inherit"], timeout, ...options });
  children.add(child);
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8").on("data", (text) => (stdout += text));
  child.stderr?.setEncoding("utf8").on("data", (text) => (stderr += text));
  const result = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve(signal ?? code));
  }).finally(() => children.delete(child));
  if (result !== 0) throw new Error(`${title} failed (${result})\n${stdout}${stderr}`.trimEnd());
  return stdout.trim();
}
const docker = (...args) => run("docker", args, { quiet: true });

/** Only finds what this run has made. Synchronous, so that it also works while the process ends. */
function cleanUp() {
  const kinds = [
    ["containers", ["ps", "--all"], ["rm", "--force", "--volumes"]],
    ["networks", ["network", "ls"], ["network", "rm"]],
    ["images", ["image", "ls"], ["image", "rm", "--force"]],
  ];
  let clean = true;
  for (const [name, list, remove] of kinds) {
    const call = (args) => spawnSync("docker", args, { encoding: "utf8", timeout: MINUTE });
    const found = call([...list, "--quiet", "--filter", `label=${label}`]);
    const ids = [...new Set((found.stdout ?? "").split("\n").filter(Boolean))];
    const removed = found.status === 0 && ids.length > 0 ? call([...remove, ...ids]) : found;
    if (removed.status === 0) continue;
    clean = false;
    console.error(`Could not delete the ${name} with the label ${label}:\n${removed.stderr || removed.error}`);
  }
  return clean;
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    children.forEach((child) => child.kill("SIGKILL"));
    cleanUp();
    rmSync(temporary, { recursive: true, force: true, maxRetries: 5 });
    process.exit(1);
  });
}

/** All that there is to see in CI. */
function showLogs(system) {
  for (const name of ["app", "nginx", "caddy"]) {
    const container = `${id}-${system}-${name}`;
    for (const args of [["inspect", "--format", "{{json .State}}", container], ["logs", "--timestamps", "--tail", "300", container]]) {
      console.log(`--- docker ${args.join(" ")}`);
      spawnSync("docker", args, { stdio: ["ignore", "inherit", "inherit"], timeout: MINUTE });
    }
  }
  console.log("---");
}

/** The status of the answer, or the error. */
const get = (url, ca) =>
  new Promise((resolve) => {
    const options = { agent: false, ca, signal: AbortSignal.timeout(10_000) };
    (ca ? https : http).get(url, options, (response) => resolve(response.resume().statusCode)).on("error", resolve);
  });

async function testSystem(system, app) {
  const image = `${id}:${system}`;
  const network = `${id}-${system}`;
  const appContainer = `${id}-${system}-app`;

  writeFileSync(join(app, "Dockerfile"), withTarball(DOCKERFILES[system](), TARBALL));
  await run("docker", ["build", "--progress", "plain", "--label", label, "--tag", image, "."], { cwd: app, timeout: 20 * MINUTE });

  try {
    await docker("network", "create", "--label", label, network);
    // nginx.conf calls it "app".
    await docker("run", "--detach", "--label", label, "--name", appContainer, "--network", network, "--network-alias", "app", image);
    /** Starts a proxy, and waits until the app answers through it. Returns its URL, and the file with its CA. */
    const startProxy = async (name, image, config, port) => {
      const container = `${id}-${system}-${name}`;
      // Downloads the image, if it is not there.
      await run("docker", ["run", "--detach", "--label", label, "--name", container, "--network", network, "--publish", `127.0.0.1::${port}`, "--volume", `${config}:ro`, image]);
      const published = /:(\d+)$/m.exec(await docker("port", container, `${port}/tcp`))?.[1];
      assert.ok(published, `${name} has no port`);
      const secure = port === 443;
      const url = secure ? `https://localhost:${published}` : `http://127.0.0.1:${published}`;
      const ca = join(temporary, `${system}-${name}.crt`);
      let last;
      const answers = async () => {
        try {
          if (secure) writeFileSync(ca, await docker("exec", container, "cat", "/data/caddy/pki/authorities/local/root.crt"));
          last = await get(`${url}/client`, secure ? readFileSync(ca) : undefined);
        } catch (error) {
          last = error;
        }
        return last === 200;
      };
      for (const deadline = Date.now() + MINUTE; !(await answers()); await sleep(500)) {
        for (const name of [appContainer, container]) {
          assert.equal(await docker("inspect", "--format", "{{.State.Running}}", name), "true", `the container ${name} stopped`);
        }
        assert.ok(Date.now() < deadline, `the app did not answer through ${name}: ${last}`);
      }
      return { url, ca };
    };
    const nginx = await startProxy("nginx", NGINX, `${join(docs, "nginx.conf")}:/etc/nginx/conf.d/default.conf`, 80);
    const config = join(temporary, "Caddyfile");
    writeFileSync(config, caddyfile());
    const caddy = await startProxy("caddy", CADDY, `${config}:/etc/caddy/Caddyfile`, 443);

    // All checks run, also after one has failed, because a run in CI takes long.
    let failed = 0;
    const check = async (name, action) => {
      try {
        await action();
        console.log(`  ok      ${name}`);
      } catch (error) {
        failed++;
        console.log(`  FAILED  ${name}\n${error.message.replace(/^/gm, "          ")}`);
      }
    };
    console.log(`[${system}] checks of the image`);
    await check("the app runs as the user node", async () => {
      assert.equal(await docker("exec", appContainer, "id", "-un"), "node");
    });
    await check("the image does not contain Go", async () => {
      const find = ["find", "/", "-xdev", "-type", "f", "(", "-name", "go", "-o", "-name", "gofmt", ")"];
      assert.equal(await docker("exec", "--user", "root", appContainer, ...find), "");
    });
    const script = (name, ...args) => ["--disable-warning=ExperimentalWarning", join(import.meta.dirname, name), ...args];
    console.log(`[${system}] checks through nginx`);
    await check("all of these", () => run(process.execPath, script("checks.mjs", nginx.url, "nginx"), { cwd: app }));
    console.log(`[${system}] checks through Caddy, with HTTPS`);
    const env = { ...process.env, NODE_EXTRA_CA_CERTS: caddy.ca };
    await check("all of these", () => run(process.execPath, script("checks.mjs", caddy.url, "Caddy"), { cwd: app, env }));
    console.log(`[${system}] checks through Caddy, in Chromium`);
    await check("all of these", () => run(process.execPath, script("browser.mjs", caddy.url)));
    assert.equal(failed, 0, "some checks failed, see above");
  } catch (error) {
    showLogs(system);
    throw error;
  }
}

const started = Date.now();
const failed = [];
try {
  const app = await createApp(temporary, run);
  for (const system of systems) {
    try {
      await testSystem(system, app);
      console.log(`[${system}] passed`);
    } catch (error) {
      failed.push(system);
      console.error(`\n[${system}] FAILED: ${error.stack}`);
    }
    // The next image needs the space.
    if (!cleanUp()) failed.push("cleaning up");
  }
} catch (error) {
  failed.push("creating the app");
  console.error(error);
} finally {
  if (!cleanUp()) failed.push("cleaning up");
  rmSync(temporary, { recursive: true, force: true, maxRetries: 5 });
}
const seconds = Math.round((Date.now() - started) / 1000);
console.log(failed.length > 0 ? `Failed after ${seconds} s: ${[...new Set(failed)].join(", ")}` : `Passed after ${seconds} s: ${systems.join(", ")}`);
process.exit(failed.length > 0 ? 1 : 0);
