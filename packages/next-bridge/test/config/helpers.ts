import { type ChildProcess, execFile, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { copyApp, packageRoot, temporaryFolder } from "../codegen/helpers";

export const run = promisify(execFile);

/** An installed copy of this package, with the current source built. Inside the package, for its dependencies. */
let installed: string;

export async function installPackage(): Promise<void> {
  installed = await mkdtemp(join(packageRoot, "node_modules/.config-test-"));
  const tsdown = join(packageRoot, "node_modules/tsdown/dist/run.mjs");
  await Promise.all([
    run(process.execPath, [tsdown, "--out-dir", join(installed, "dist"), "--no-dts"], { cwd: packageRoot }),
    ...["package.json", "go", "go-scanner"].map((name) =>
      cp(join(packageRoot, name), join(installed, name), { recursive: true }),
    ),
  ]);
}

export const removePackage = () => rm(installed, { recursive: true, force: true, maxRetries: 5 });

export async function write(root: string, files: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
}

async function linkModules(root: string): Promise<void> {
  const modules = join(root, "node_modules");
  await mkdir(modules);
  const names = (await readdir(join(packageRoot, "node_modules"))).filter((name) => !name.startsWith("."));
  await Promise.all(names.map((name) => symlink(join(packageRoot, "node_modules", name), join(modules, name))));
  await symlink(installed, join(modules, "next-go-bridge"));
}

export const tsRoute = (name: string) => `import { defineHandler } from "next-go-bridge/server";
export const GET = defineHandler({ handler: async function ${name}() { return []; } });
`;

/** An app with one TS route and the given files, where `next-go-bridge` is installed. */
export async function createTsApp(files: Record<string, string> = {}): Promise<string> {
  const root = await temporaryFolder();
  await linkModules(root);
  await write(root, { "package.json": "{}", "app/api/post/route.ts": tsRoute("list"), ...files });
  return root;
}

export const goConfig = `import { withNextBridge } from "next-go-bridge/config";
export default withNextBridge({ experimental: { goRoutes: true } });
`;

/** A copy of test/fixtures/app, which has Go and TS routes, where `next-go-bridge` is installed. */
export async function createGoApp(files: Record<string, string> = {}): Promise<string> {
  const root = await copyApp();
  await linkModules(root);
  await write(root, { "package.json": "{}", "next.config.mjs": goConfig, ...files });
  return root;
}

/** What Next sets depends on the command, and Vitest and pnpm set some of it too. */
export function cleanEnv(env: Record<string, string> = {}): NodeJS.ProcessEnv {
  const { NODE_ENV: _, NODE_PATH: __, ...inherited } = process.env;
  return { ...inherited, NEXT_TELEMETRY_DISABLED: "1", ...env } as unknown as NodeJS.ProcessEnv;
}

export type Running = { child: ChildProcess; output: () => string };
const processes: ChildProcess[] = [];

export function start(args: string[], cwd: string, env: Record<string, string> = {}): Running {
  // A process group, so that `stopProcesses` also stops the server that `next dev` starts.
  const child = spawn(process.execPath, args, {
    cwd,
    env: cleanEnv(env),
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  processes.push(child);
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output += chunk));
  return { child, output: () => output };
}

export const exited = ({ child }: Running) =>
  new Promise<number | null>((resolve) =>
    child.exitCode !== null || child.signalCode !== null ? resolve(child.exitCode) : child.once("close", resolve),
  );

export function stopProcesses(): void {
  for (const { pid } of processes.splice(0)) {
    try {
      process.kill(-pid!, "SIGKILL");
    } catch {
      // All of them have ended.
    }
  }
}

/** Loads next.config with Next, like its commands do. The process stays alive with `stay`. */
export function loadConfig(root: string, phase: string, { stay = false, env = {} } = {}): Running {
  const code = `
    process.env.NODE_ENV = ${JSON.stringify(phase.includes("development") ? "development" : "production")};
    const { default: loadConfig } = require(require.resolve("next/dist/server/config", { paths: [${JSON.stringify(root)}] }));
    loadConfig(${JSON.stringify(phase)}, ${JSON.stringify(root)}).then(
      ({ basePath }) => {
        console.log("loaded " + JSON.stringify({ basePath }));
        ${stay ? "setInterval(() => {}, 1000);" : ""}
      },
      (error) => { console.error(error); process.exitCode = 1; },
    );`;
  // Not in the app, to prove that the root is not simply the current folder.
  return start(["-e", code], packageRoot, env);
}

export const DEV = "phase-development-server";
export const BUILD = "phase-production-build";

export const generated = (root: string, name = "types.d.ts") =>
  readFile(join(root, ".next-bridge/generated", name), "utf8").catch(() => "");

/**
 * Waits for something that has no fixed duration. The limit is only for a test that fails. It is long,
 * because a CI machine without a build cache first compiles the scanner.
 */
export async function until(condition: () => unknown, message: () => string = () => ""): Promise<void> {
  for (const deadline = Date.now() + 180_000; !(await condition()); ) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${condition}\n${message()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
