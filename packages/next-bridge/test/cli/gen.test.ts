import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatDiagnostic } from "../../src/cli/gen";
import { copyApp, edit, packageRoot, removeTemporaryFolders, temporaryFolder } from "../codegen/helpers";

// The tests run the built command in a process of its own, because it loads next.config and changes
// process.env. The build has to be inside the package, where it finds the source of the Go scanner.
let dist: string;

beforeAll(async () => {
  dist = await mkdtemp(join(packageRoot, "node_modules/.cli-test-"));
  const tsdown = join(packageRoot, "node_modules/tsdown/dist/run.mjs");
  await promisify(execFile)(process.execPath, [tsdown, "--out-dir", dist, "--no-dts"], { cwd: packageRoot });
}, 60_000);

afterAll(async () => {
  await rm(dist, { recursive: true, force: true });
  await removeTemporaryFolders();
});

type Output = { code: number; stdout: string; stderr: string };

function cli(root: string, args = ["gen"], env: Record<string, string> = {}): Promise<Output> {
  // Vitest sets NODE_ENV, and pnpm sets NODE_PATH, where Node also finds Next.js.
  const { NODE_ENV: _, NODE_PATH: __, ...inherited } = process.env;
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [join(dist, "cli/index.js"), ...args],
      { cwd: root, env: { ...inherited, ...env } as NodeJS.ProcessEnv, timeout: 60_000 },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") return reject(error);
        resolve({ code: error ? Number(error.code) : 0, stdout, stderr });
      },
    );
  });
}

/** An app with one TS route and the given files. */
async function createApp(files: Record<string, string> = {}): Promise<string> {
  const root = await temporaryFolder();
  await symlink(join(packageRoot, "node_modules"), join(root, "node_modules"));
  const all = {
    "package.json": "{}",
    "app/api/post/route.ts": `import { defineHandler } from "next-go-bridge/server";
export const GET = defineHandler({ handler: async function list() { return []; } });
`,
    ...files,
  };
  for (const [name, content] of Object.entries(all)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
  return root;
}

const readManifest = (root: string) =>
  readFile(join(root, ".next-bridge/generated/manifest.client.ts"), "utf8");

describe("next.config", { timeout: 60_000 }, () => {
  const cases: [name: string, files: Record<string, string>, basePath: string, trailingSlash: boolean][] = [
    ["no config", {}, "", false],
    ["CommonJS .js", { "next.config.js": `module.exports = { basePath: "/docs", trailingSlash: true };` }, "/docs", true],
    [
      "ESM .js",
      { "package.json": `{ "type": "module" }`, "next.config.js": `export default { basePath: "/docs" };` },
      "/docs",
      false,
    ],
    ["object in .mjs", { "next.config.mjs": `export default { trailingSlash: true };` }, "", true],
    [
      "function in .mjs, called like next build does",
      { "next.config.mjs": "export default (phase) => ({ basePath: `/${phase}/${process.env.NODE_ENV}` });" },
      "/phase-production-build/production",
      false,
    ],
    [
      "object in .ts with a local import",
      {
        "base.ts": `export const basePath: string = "/docs";`,
        "next.config.ts": `import type { NextConfig } from "next";
import { basePath } from "./base";
export default { basePath, trailingSlash: true } satisfies NextConfig;`,
      },
      "/docs",
      true,
    ],
    [
      "async function in .ts",
      {
        "package.json": `{ "type": "module" }`,
        "next.config.ts": `import type { NextConfig } from "next";
export default async (): Promise<NextConfig> => ({ basePath: "/docs" });`,
      },
      "/docs",
      false,
    ],
    [
      "value from .env",
      { ".env.production": "DOCS_PATH=/docs", "next.config.mjs": `export default { basePath: process.env.DOCS_PATH };` },
      "/docs",
      false,
    ],
  ];

  it.each(cases)("%s", async (_name, files, basePath, trailingSlash) => {
    const root = await createApp(files);
    expect(await cli(root)).toEqual({ code: 0, stdout: "Generated .next-bridge/generated\n", stderr: "" });
    expect(await readManifest(root)).toContain(
      `basePath: ${JSON.stringify(basePath)},\n  trailingSlash: ${trailingSlash},`,
    );
  });

  it.each(["next.config.mjs", "next.config.ts"])("can tell in %s that gen loads it", async (name) => {
    const root = await createApp({
      [name]: `export default () => ({ basePath: "/" + globalThis[Symbol.for("next-bridge.gen")] });`,
    });
    expect((await cli(root)).code).toBe(0);
    expect(await readManifest(root)).toContain(`basePath: "/true"`);
  });

  it("does not wait for something that the config left running", async () => {
    const root = await createApp({ "next.config.mjs": `setInterval(() => {}, 1000); export default {};` });
    expect((await cli(root)).code).toBe(0);
  });

  it("reports a config that throws, and writes nothing", async () => {
    const root = await createApp({ "next.config.mjs": `\nthrow new Error("no database");` });
    const { code, stderr } = await cli(root);
    expect(code).toBe(1);
    expect(stderr).toContain(`next-bridge: the Next.js config of ${root} could not be loaded.`);
    expect(stderr).toMatch(/Error: no database\n.*next\.config\.mjs:2:/);
    expect(existsSync(join(root, ".next-bridge"))).toBe(false);
  });
});

describe("gen", { timeout: 120_000 }, () => {
  it("works without Go if there is no route.go", async () => {
    const root = await createApp();
    expect(await cli(root, ["gen"], { PATH: root })).toMatchObject({ code: 0, stderr: "" });
    expect(await readdir(join(root, ".next-bridge"))).toEqual(["generated"]);
  });

  it("explains how to install Go if there is a route.go", async () => {
    const root = await createApp({ "app/api/user/route.go": "package user\n" });
    const { code, stderr } = await cli(root, ["gen"], { PATH: root });
    expect(code).toBe(1);
    expect(stderr).toBe(
      'next-bridge: app/api/user/route.go needs Go, but the "go" command was not found. ' +
        "Install Go from https://go.dev/dl and make sure that it is in PATH.\n",
    );
  });

  it("compiles the scanner once, and succeeds with warnings", async () => {
    const root = await copyApp();
    await mkdir(join(root, "node_modules"));
    await symlink(packageRoot, join(root, "node_modules/next-go-bridge"));
    await edit(root, "internal/blog/blog.go", "Total int ", "Total int64 ");
    const cache = join(root, ".next-bridge/cache");
    const first = await cli(root);
    expect(first).toMatchObject({ code: 0, stdout: "Generated .next-bridge/generated\n" });
    expect(first.stderr).toMatch(/^warning: internal\/blog\/blog\.go:\d+: .+\n {2}\S.+\n$/);

    const [scanner, ...others] = await readdir(cache);
    expect(others).toEqual([]);
    const { ino, mtimeNs } = await stat(join(cache, scanner!), { bigint: true });
    expect(await cli(root)).toEqual(first);
    expect(await readdir(cache)).toEqual([scanner]);
    expect(await stat(join(cache, scanner!), { bigint: true })).toMatchObject({ ino, mtimeNs });
  });

  it("fails with file, line, and hint, and keeps the last output", async () => {
    const root = await createApp();
    await cli(root);
    const before = await readManifest(root);
    await edit(root, "app/api/post/route.ts", "function list(", "function (");
    const { code, stdout, stderr } = await cli(root);
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).toMatch(/^error: app\/api\/post\/route\.ts:2: .+\n {2}\S.+\n/);
    expect(stderr).toContain("next-bridge: .next-bridge/generated was not updated because of the errors above.\n");
    expect(await readManifest(root)).toBe(before);
  });

  it("refuses a folder that is not an app", async () => {
    const root = await createApp({ "lib/x.ts": "" });
    const { code, stderr } = await cli(join(root, "lib"));
    expect(code).toBe(1);
    expect(stderr).toBe(
      `next-bridge: ${join(root, "lib")} has no app or src/app folder. Run this command in the folder with next.config.\n`,
    );
    expect(existsSync(join(root, "lib/.next-bridge"))).toBe(false);
  });

  it("explains that Next.js is missing", async () => {
    const root = await createApp();
    await rm(join(root, "node_modules"));
    const { code, stderr } = await cli(root);
    expect(code).toBe(1);
    expect(stderr).toBe(`next-bridge: Next.js was not found from ${root}. Install the dependencies of the app first.\n`);
  });
});

describe("command line", () => {
  it("is executable", async () => {
    const file = join(dist, "cli/index.js");
    expect((await readFile(file, "utf8")).split("\n")[0]).toBe("#!/usr/bin/env node");
    const { stdout } = await promisify(execFile)(file, ["--help"]);
    expect(stdout).toMatch(/^Usage: next-go-bridge <command>\n/);
  });

  it.each([
    [[], "Missing command."],
    [["nope"], 'Unknown command "nope".'],
    [["gen", "extra"], 'Unexpected argument "extra".'],
    [["gen", "--watch"], "Unknown option '--watch'"],
  ])("rejects %j", async (args, message) => {
    const { code, stdout, stderr } = await cli(packageRoot, args);
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).toContain(`next-bridge: ${message}`);
    expect(stderr).toContain("Usage: next-go-bridge <command>");
  });
});

it("formats a diagnostic", () => {
  const diagnostic = {
    severity: "error",
    code: "invalid-source",
    message: "Broken.",
    hint: "Fix it.\nThen retry.",
    file: "app/api/route.go",
    line: 3,
  } as const;
  expect(formatDiagnostic(diagnostic)).toBe("error: app/api/route.go:3: Broken.\n  Fix it.\n  Then retry.");
  expect(formatDiagnostic({ ...diagnostic, hint: "" })).toBe("error: app/api/route.go:3: Broken.");
});
