import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { packageRoot, removeTemporaryFolders, temporaryFolder, tsc, writeTsconfig } from "../codegen/helpers";
import {
  BUILD,
  createTsApp,
  exited,
  generated,
  installPackage,
  loadConfig,
  removePackage,
  run,
  start,
  stopProcesses,
  write,
} from "../config/helpers";

/** Go modules come from this machine. The SDK is not published, so asking for it fails. */
let goEnv: Record<string, string>;

beforeAll(async () => {
  for (const module of ["go", "go-scanner"]) await run("go", ["-C", join(packageRoot, module), "mod", "download"]);
  const { stdout } = await run("go", ["env", "GOMODCACHE"]);
  goEnv = { GOPROXY: `file://${stdout.trim()}/cache/download`, GONOSUMDB: "*" };
  await installPackage();
}, 120_000);

afterAll(async () => {
  stopProcesses();
  await Promise.all([removePackage(), removeTemporaryFolders()]);
});

async function init(root: string, env: Record<string, string> = {}): Promise<{ code: number | null; output: string }> {
  const cli = start([join(root, "node_modules/next-go-bridge/dist/cli/index.js"), "init"], root, { ...goEnv, ...env });
  const code = await exited(cli);
  return { code, output: cli.output() };
}

const git = async (root: string, ...args: string[]) =>
  (await run("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: root })).stdout;

async function commit(root: string): Promise<void> {
  if (!existsSync(join(root, ".git"))) await git(root, "init", "-q");
  await git(root, "add", "-A");
  await git(root, "commit", "-q", "--allow-empty", "-m", "test");
}

const text = (root: string, file: string) => readFile(join(root, file), "utf8");

/** What create-next-app generates, where it matters. */
const files = {
  "package.json": `{ "name": "web" }`,
  ".gitignore": "# dependencies\n/node_modules\n",
  "next.config.ts": `import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
};

export default nextConfig;
`,
  "tsconfig.json": `{
  "compilerOptions": {
    "strict": true, // keep this
  },
  "include": [
    "next-env.d.ts",
    "**/*.ts"
  ],
  "exclude": ["node_modules"]
}
`,
};

/** PATH with only some commands. No system folders: on Linux, /bin can have Go. */
async function pathWith(...commands: string[]): Promise<string> {
  const folder = await temporaryFolder();
  for (const command of commands) {
    const { stdout } = await run("which", [command]);
    await writeFile(join(folder, command), `#!/bin/sh\nexec "${stdout.trim()}" "$@"\n`);
    await chmod(join(folder, command), 0o755);
  }
  return folder;
}

/** Asks the launcher like gopls does. */
function ask(launcher: string, cwd: string, patterns: string[]): Promise<{ NotHandled?: boolean; Roots?: string[]; Packages?: { GoFiles: string[]; Errors?: unknown[] }[] }> {
  return new Promise((resolve, reject) => {
    const child = spawn(launcher, patterns, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(JSON.parse(stdout)) : reject(new Error(stderr))));
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ mode: 7, env: [], build_flags: [], tests: false, overlay: {} }));
  });
}

const goRoute = `package route

import "net/http"

func GET(w http.ResponseWriter, r *http.Request) { _ = ParamValues(r, "id") }
`;
const route = "app/api/user/[id]/route.go";

describe("next-go-bridge init", { timeout: 120_000, concurrent: true }, () => {
  it("sets up an app, and changes nothing the second time", async () => {
    const root = await createTsApp(files);
    await commit(root);
    const first = await init(root);
    expect(first.code, first.output).toBe(0);
    expect(await git(root, "status", "--porcelain", "-uall")).toBe(
      [" M .gitignore", " M next.config.ts", " M tsconfig.json"]
        .concat([".vscode/next-bridge-driver", ".vscode/settings.json", "go.mod", "go.sum", "lib/api.client.ts", "lib/api.server.ts"].map((file) => `?? ${file}`))
        .join("\n") + "\n",
    );
    expect(await text(root, ".gitignore")).toBe(`${files[".gitignore"]}\n# next-bridge\n.next-bridge/\n`);
    expect(await text(root, "next.config.ts")).toContain("export default withNextBridge(nextConfig);");
    expect(await text(root, "next.config.ts")).toContain("experimental: { goRoutes: true },");
    expect(await text(root, "tsconfig.json")).toBe(
      files["tsconfig.json"].replace(`"**/*.ts"\n`, `"**/*.ts",\n    ".next-bridge/generated"\n`),
    );
    expect(await text(root, "lib/api.client.ts")).toBe(await readFile(join(packageRoot, "../../examples/demo/lib/api.client.ts"), "utf8"));
    expect(await text(root, "lib/api.server.ts")).toBe(`import { createServerClient } from "next-go-bridge/client/server";
// import { direct } from "../.next-bridge/generated/manifest.direct";
import { manifest } from "../.next-bridge/generated/manifest.server";

export const api = createServerClient(manifest, {
  // Calls route.ts files without HTTP. To turn it on, uncomment \`direct\` and its import.
  // Warning: these calls skip proxy.ts, and the redirects, rewrites, and headers of next.config.
  // Every handler must then check by itself who may call it.
  // direct,
});
`);
    expect(await text(root, ".vscode/settings.json")).toBe(`{
  "go.toolsEnvVars": {
    "GOPACKAGESDRIVER": "\${workspaceFolder}/.vscode/next-bridge-driver"
  }
}
`);
    expect(await text(root, "go.mod")).toContain("module example.com/web\n");
    expect(await generated(root)).toContain("post: {");
    const changed = (await git(root, "status", "--porcelain", "-uall")).split("\n").map((line) => line.slice(3)).sort();
    expect(first.output).toContain(`\nChanged:${changed.map((file) => `\n  ${file}`).join("").slice(3)}\n\n`);
    expect(first.output).toContain("\n  4. Restart the Go language server if your editor is open.\n  5. If you use an AI agent");
    expect(first.output).toContain('"npx skills add nrmadi02/next-bridge"');
    expect(existsSync(join(root, "AGENTS.md"))).toBe(false);

    await commit(root);
    expect(await git(root, "ls-files", "-s", ".vscode/next-bridge-driver")).toMatch(/^100755 /);
    const second = await init(root);
    expect(second.code, second.output).toBe(0);
    expect(second.output).toContain("No files were changed.");
    expect(second.output).not.toContain("skills");
    expect(await git(root, "status", "--porcelain", "-uall")).toBe("");

    const next = loadConfig(root, BUILD, { env: goEnv });
    expect(await exited(next), next.output()).toBe(0);
  });

  it("supports a JavaScript app in src without Go, and adds the rest later", async () => {
    const root = await createTsApp({
      "next.config.js": "/** @type {import('next').NextConfig} */\nmodule.exports = {\n  basePath: '/docs',\n}\n",
      "src/app/api/user/route.ts": `import { defineHandler } from "next-go-bridge/server";\nexport const GET = defineHandler({ handler: async function find() { return 1; } });\n`,
      "src/lib/api.client.js": "// mine\n",
    });
    await rm(join(root, "app"), { recursive: true });
    const first = await init(root, { PATH: await pathWith("git"), npm_config_user_agent: "bun/1.4.0 npm/? node/v26.3.0 darwin arm64" });
    expect(first.code, first.output).toBe(0);
    expect(first.output).toContain("Go is not installed");
    expect(first.output).toContain('run "bunx next-go-bridge init" again');
    expect(first.output).toContain("\n  4. If you use an AI agent");
    expect((await readdir(root)).sort()).toEqual([".gitignore", ".next-bridge", "next.config.js", "node_modules", "package.json", "src"]);
    expect(await text(root, "next.config.js")).toBe(
      "const { withNextBridge } = require('next/x')\n\n/** @type {import('next').NextConfig} */\nmodule.exports = withNextBridge({\n  basePath: '/docs',\n})\n".replace("next/x", "next-go-bridge/config"),
    );
    expect(await readdir(join(root, "src/lib"))).toEqual(["api.client.js", "api.server.ts"]);
    expect(await text(root, "src/lib/api.server.ts")).toContain(`"../../.next-bridge/generated/manifest.server"`);
    expect(await generated(root, "manifest.client.ts")).toContain('basePath: "/docs"');

    const second = await init(root);
    expect(second.code, second.output).toBe(0);
    expect(await text(root, "next.config.js")).toContain("  basePath: '/docs',\n  experimental: { goRoutes: true },\n})");
    expect(existsSync(join(root, "go.mod"))).toBe(true);
    expect(await text(root, "src/lib/api.client.js")).toBe("// mine\n");
  });

  it.each(["", "src/"])("creates a lib/api.server.ts whose direct calls can be uncommented (%s)", async (source) => {
    const root = await createTsApp({ "tsconfig.json": "{}" });
    if (source) {
      await mkdir(join(root, "src"));
      await run("mv", [join(root, "app"), join(root, "src/app")]);
    }
    expect((await init(root)).code).toBe(0);
    const tsconfig = await text(root, "tsconfig.json");
    await writeTsconfig(root);
    await write(root, { "tsconfig.json": (await text(root, "tsconfig.json")).replace('"include":["app","lib",', `"include":["${source}app","${source}lib",`) });
    expect(await tsc(root)).toEqual([]);

    const file = `${source}lib/api.server.ts`;
    const enabled = (await text(root, file)).replace("// import { direct }", "import { direct }").replace("// direct,", "direct,");
    expect(enabled).toMatch(/^import \{ direct \}/m);
    expect(enabled).toMatch(/^  direct,$/m);
    const use = `import { api } from "./api.server";\nexport const posts: Promise<unknown[]> = api.post.list();\n`;
    await write(root, { [file]: enabled, [`${source}lib/use.ts`]: use });
    expect(await tsc(root)).toEqual([]);

    // Next would also follow the paths to src/ that `tsc` needs here.
    await write(root, { "tsconfig.json": tsconfig });
    expect((await init(root)).output).toContain("No files were changed.");
    expect(await text(root, file)).toBe(enabled);
  });

  it("creates next.config if there is none", async () => {
    const root = await createTsApp({ "tsconfig.json": "{}" });
    expect((await init(root)).code).toBe(0);
    expect(await text(root, "next.config.ts")).toContain("withNextBridge(nextConfig)");
    expect(await text(root, "tsconfig.json")).toBe(`{ "include": ["**/*", ".next-bridge/generated"] }`);
    expect((await init(root)).output).toContain("No files were changed.");
  });

  it("prints the change for a config that it does not know", async () => {
    const config = "export default () => ({ basePath: '/docs' });\n";
    const root = await createTsApp({ "next.config.mjs": config, "tsconfig.json": `{ "extends": "./base.json" }`, "base.json": "{}" });
    const { code, output } = await init(root);
    expect(code, output).toBe(0);
    expect(await text(root, "next.config.mjs")).toBe(config);
    expect(output).toContain("next.config.mjs was not changed");
    expect(output).toContain(`import { withNextBridge } from "next-go-bridge/config";`);
    expect(output).toContain("experimental: { goRoutes: true }");
    expect(await text(root, "tsconfig.json")).toBe(`{ "extends": "./base.json" }`);
    expect(output).toContain(`Add ".next-bridge/generated" to its "include"`);

    // Done by hand, in a form that it still does not know.
    const wrapped = `import { withNextBridge } from "next-go-bridge/config";\nexport default withNextBridge(() => ({ experimental: { goRoutes: true } }));\n`;
    await write(root, { "next.config.mjs": wrapped });
    expect((await init(root)).output).not.toContain("next.config.mjs");
  });

  it("sets up everything else if Go has a problem", async () => {
    const root = await createTsApp(files);
    const bin = await temporaryFolder();
    await writeFile(join(bin, "go"), "#!/bin/sh\necho go1.20.1\n");
    await chmod(join(bin, "go"), 0o755);
    const { code, output } = await init(root, { PATH: `${bin}:${process.env.PATH}` });
    expect(code).toBe(1);
    expect(output).toContain("Go 1.20.1 is too old");
    expect(output).toContain("the setup is not complete");
    expect(await text(root, "next.config.ts")).toContain("withNextBridge(nextConfig)");
    expect(existsSync(join(root, "lib/api.server.ts"))).toBe(true);
    expect(existsSync(join(root, ".vscode"))).toBe(false);
  });

  it("changes nothing if next.config fails or the package is missing", async () => {
    const root = await createTsApp({ ...files, "next.config.ts": "throw new Error('no database');" });
    const failed = await init(root);
    expect([failed.code, failed.output]).toEqual([1, expect.stringContaining("no database")]);
    await write(root, files);
    // Like npx does if the package is not installed.
    const link = join(root, "node_modules/next-go-bridge");
    const cli = join(await realpath(link), "dist/cli/index.js");
    await rm(link);
    const missing = start([cli, "init"], root);
    expect(await exited(missing)).toBe(1);
    expect(missing.output()).toMatch(/^next-bridge: the next-go-bridge package is not installed/);
    expect((await readdir(root)).sort()).toEqual([".gitignore", "app", "next.config.ts", "node_modules", "package.json", "tsconfig.json"]);

    // Yarn installs packages without node_modules by default, so "not installed" would be wrong.
    await write(root, { ".pnp.cjs": "" });
    const plugAndPlay = start([cli, "init"], root);
    expect(await exited(plugAndPlay)).toBe(1);
    expect(plugAndPlay.output()).toMatch(/^next-bridge: Yarn .* Plug'n'Play/);
    expect(plugAndPlay.output()).toContain(`Add "nodeLinker: node-modules" to ${join(root, ".yarnrc.yml")}`);
    expect(existsSync(join(root, "lib"))).toBe(false);
  });
});

describe("editor", { timeout: 120_000, concurrent: true }, () => {
  const settings = ".vscode/settings.json";

  it("keeps the format of the settings", async () => {
    const root = await createTsApp({
      ...files,
      [settings]: `{\n\t// Tabs\n\t"editor.tabSize": 4, // four\n\t"go.toolsEnvVars": {\n\t\t"CGO_ENABLED": "0" /* off */,\n\t},\n}\n`,
    });
    expect((await init(root)).code).toBe(0);
    expect(await text(root, settings)).toBe(
      `{\n\t// Tabs\n\t"editor.tabSize": 4, // four\n\t"go.toolsEnvVars": {\n\t\t"CGO_ENABLED": "0" /* off */,\n\t\t"GOPACKAGESDRIVER": "\${workspaceFolder}/.vscode/next-bridge-driver",\n\t},\n}\n`,
    );
  });

  it.each([
    ["another driver", `{ "go.toolsEnvVars": { "GOPACKAGESDRIVER": "/my/driver" } }`, "already sets GOPACKAGESDRIVER"],
    ["a file that it cannot read", `{ "editor.tabSize": `, "could not be read"],
  ])("does not change %s", async (_name, content, message) => {
    const root = await createTsApp({ ...files, [settings]: content });
    const { code, output } = await init(root);
    expect(code, output).toBe(0);
    expect(await text(root, settings)).toBe(content);
    expect(output).toContain(message);
  });

  it("respects a driver in the environment", async () => {
    const root = await createTsApp(files);
    const { code, output } = await init(root, { GOPACKAGESDRIVER: "/my/driver" });
    expect(code, output).toBe(0);
    expect(output).toContain("GOPACKAGESDRIVER is set in your environment");
    expect(existsSync(join(root, ".vscode"))).toBe(false);
  });

  it("supports a monorepo that is open in the editor", async () => {
    const root = await createTsApp(files);
    const top = join(await temporaryFolder(), "mono");
    const app = join(top, "apps/web");
    await mkdir(dirname(app), { recursive: true });
    await run("mv", [root, app]);
    await write(top, { ".gitignore": "node_modules\n.next-bridge\n" });
    await git(top, "init", "-q");

    const first = await init(app);
    expect(first.code, first.output).toBe(0);
    expect(existsSync(join(top, ".vscode"))).toBe(false);
    expect(first.output).toContain('"${workspaceFolder}/apps/web/.vscode/next-bridge-driver"');
    expect(await text(app, ".gitignore")).toBe(files[".gitignore"]);

    await write(top, { [settings]: "" });
    expect((await init(app)).code).toBe(0);
    expect(await text(top, settings)).toContain('"${workspaceFolder}/apps/web/.vscode/next-bridge-driver"');
    expect(await text(app, settings)).toContain('"${workspaceFolder}/.vscode/next-bridge-driver"');
  });

  it("commits the launcher if only the settings are", async () => {
    const root = await createTsApp({ ...files, ".gitignore": "/node_modules\n.vscode/*\n!.vscode/settings.json\n" });
    await git(root, "init", "-q");
    expect((await init(root)).code).toBe(0);
    await commit(root);
    expect(await git(root, "ls-files", ".vscode")).toBe(".vscode/next-bridge-driver\n.vscode/settings.json\n");
    expect((await init(root)).output).toContain("No files were changed.");
  });

  it("explains how to commit the launcher if Git ignores its folder", async () => {
    const root = await createTsApp({ ...files, ".gitignore": "/node_modules\n.vscode/\n", ".vscode/settings.json": "{}\n" });
    await git(root, "init", "-q");
    await git(root, "add", "-f", ".vscode/settings.json");
    await commit(root);
    const { code, output } = await init(root);
    expect(code, output).toBe(0);
    expect(output).toContain("git add -f .vscode/next-bridge-driver");
    expect(await text(root, ".gitignore")).not.toContain("!/.vscode");
    await git(root, "add", "-f", ".vscode/next-bridge-driver");
    await commit(root);
    const second = await init(root);
    expect(second.output).not.toContain("git add -f");
    expect(second.output).toContain("Everything was already set up.");
    expect(await git(root, "status", "--porcelain")).toBe("");
  });

  it("does not change a lib/api.client.ts of the user, and says so", async () => {
    const root = await createTsApp({ ...files, "lib/api.client.ts": "export const api = 1;\n" });
    const { output } = await init(root);
    expect(await text(root, "lib/api.client.ts")).toBe("export const api = 1;\n");
    expect(output).toContain("lib/api.client.ts already exists and does something else");
    const second = await init(root);
    expect(second.output).toContain("\nNo files were changed.");
    expect(second.output).not.toContain("Everything was already set up");
  });

  it("answers in a new clone, before and after the first codegen", async () => {
    const root = await createTsApp({ ...files, [route]: goRoute });
    // A real folder, as npm installs it.
    const link = join(root, "node_modules/next-go-bridge");
    const installed = await realpath(link);
    await rm(link);
    await run("cp", ["-R", installed, link]);
    expect((await init(root)).code).toBe(0);
    await commit(root);
    const clone = join(await temporaryFolder(), "my app");
    await run("git", ["clone", "-q", root, clone]);
    const launcher = join(clone, ".vscode/next-bridge-driver");
    expect((await stat(launcher)).mode & 0o111).toBe(0o111);
    const pattern = `file=${join(clone, route)}`;
    expect(await ask(launcher, clone, [pattern])).toEqual({ NotHandled: true });

    // A program for another system, and one from before the driver existed.
    const cache = join(clone, ".next-bridge/cache");
    await write(cache, { "go-scanner-0000000000000000": "\x7fELF", "go-scanner-0000000000000001": "#!/bin/sh\nexit 1\n" });
    for (const name of await readdir(cache)) await chmod(join(cache, name), 0o755);
    expect(await ask(launcher, clone, [pattern])).toEqual({ NotHandled: true });

    // Like `npm install`, and then `next dev` or `next build`.
    await run("cp", ["-R", join(root, "node_modules"), clone]);
    const next = loadConfig(clone, BUILD, { env: goEnv });
    expect(await exited(next), next.output()).toBe(0);
    const answer = await ask(launcher, clone, [pattern]);
    expect(answer.Roots).toHaveLength(1);
    expect(answer.Packages![0]!.Errors ?? []).toEqual([]);
    expect(answer.Packages!.flatMap(({ GoFiles }) => GoFiles)).toContain(join(clone, route));
  });
});
