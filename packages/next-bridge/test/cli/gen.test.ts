import { execFile, spawnSync } from "node:child_process";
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

describe("routes", { timeout: 120_000 }, () => {
  const guarded = {
    // Both would end up in the output or stop the command, if it loaded the config.
    "next.config.mjs": `console.log("loaded"); throw new Error("no database");`,
    "app/api/post/route.ts": `import { defineHandler, defineStream } from "next-go-bridge/server";
import { requireUser } from "@/lib/auth";
export const POST = defineHandler({ before: requireUser, handler: async function create() {} });
export const GET = defineHandler({ handler: async function list() { return []; } });
`,
    "app/api/(shop)/my-files/[id]/route.ts": `import { defineFile } from "next-go-bridge/server";
export const GET = defineFile({
  before: async () => true,
  params: schema,
  handler: async function download() { return { body: "" }; },
});
`,
    // Does not use the SDK, so it is not an operation.
    "app/api/plain/route.ts": `export const GET = () => new Response();`,
  };
  const operations = [
    {
      operation: "myFiles.download",
      method: "GET",
      path: "/api/my-files/[id]",
      runtime: "ts",
      kind: "file",
      guard: "(inline)",
      file: "app/api/(shop)/my-files/[id]/route.ts",
      line: 2,
    },
    {
      operation: "post.list",
      method: "GET",
      path: "/api/post",
      runtime: "ts",
      kind: "json",
      guard: null,
      file: "app/api/post/route.ts",
      line: 4,
    },
    {
      operation: "post.create",
      method: "POST",
      path: "/api/post",
      runtime: "ts",
      kind: "json",
      guard: "requireUser",
      file: "app/api/post/route.ts",
      line: 3,
    },
  ];

  it("prints only the JSON, sorted, and writes nothing", async () => {
    const root = await createApp(guarded);
    const { code, stdout, stderr } = await cli(root, ["routes", "--json"]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    // The order of the keys is the one in the docs.
    expect(stdout).toBe(`${JSON.stringify(operations, null, 2)}\n`);
    expect(existsSync(join(root, ".next-bridge"))).toBe(false);
  });

  it("prints a table", async () => {
    const root = await createApp(guarded);
    const { code, stdout, stderr } = await cli(root, ["routes"]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    expect(stdout).toBe(
      [
        "METHOD  PATH                OPERATION         RUNTIME  KIND  GUARD        SOURCE",
        "GET     /api/my-files/[id]  myFiles.download  ts       file  (inline)     app/api/(shop)/my-files/[id]/route.ts:2",
        "GET     /api/post           post.list         ts       json  -            app/api/post/route.ts:4",
        "POST    /api/post           post.create       ts       json  requireUser  app/api/post/route.ts:3",
        "",
      ].join("\n"),
    );
  });

  it("lists Go and TypeScript, with warnings only on stderr", async () => {
    const root = await copyApp();
    await edit(root, "internal/blog/blog.go", "Total int ", "Total int64 ");
    const stub = "func Before[T any](guard func(context.Context) (T, error)) Option { panic(\"stub\") }";
    await edit(root, "../go-sdk/bridge.go", "func Handle[", `${stub}\n\nfunc Handle[`);
    await mkdir(join(root, "internal/auth"));
    await writeFile(
      join(root, "internal/auth/auth.go"),
      `package auth\n\nimport "context"\n\nfunc RequireUser(context.Context) (bool, error) { return true, nil }\n`,
    );
    const route = "app/api/go/posts/[id]/route.go";
    await edit(root, route, "bridge.Handle(remove)", "bridge.Handle(remove, bridge.Before(auth.RequireUser))");
    await edit(root, route, `"example.com/both/internal/blog"`, `"example.com/both/internal/auth"\n\t"example.com/both/internal/blog"`);

    const { code, stdout, stderr } = await cli(root, ["routes", "--json"]);
    expect(code).toBe(0);
    expect(stderr).toMatch(/^warning: internal\/blog\/blog\.go:\d+: .+\n {2}\S.+\n$/);
    const list = JSON.parse(stdout) as Record<string, unknown>[];
    expect(list.map(({ path, method }) => `${path} ${method}`)).toEqual(list.map(({ path, method }) => `${path} ${method}`).sort());
    expect(new Set(list.map(({ runtime }) => runtime))).toEqual(new Set(["go", "ts"]));
    expect(list.filter(({ guard }) => guard !== null)).toMatchObject([
      { operation: "go.posts.remove", method: "DELETE", path: "/api/go/posts/[id]", runtime: "go", guard: "auth.RequireUser", file: route },
    ]);
    // Only the compiled scanner.
    expect(await readdir(join(root, ".next-bridge"))).toEqual(["cache"]);
  });

  it.each([[["routes"]], [["routes", "--json"]]])("prints nothing to stdout for %j if there is an error", async (args) => {
    const root = await createApp({
      ...guarded,
      "app/api/broken/route.ts": `import { defineHandler } from "next-go-bridge/server";
export const GET = defineHandler({ ...shared, handler: async function get() {} });`,
    });
    const { code, stdout, stderr } = await cli(root, args);
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).toMatch(/^error: app\/api\/broken\/route\.ts:2: .+\n {2}\S.+\n/);
    expect(stderr).toContain("next-bridge: the operations are not listed because of the errors above.\n");
  });

  it("also checks the routes against each other", async () => {
    const list = `import { defineHandler } from "next-go-bridge/server";
export const GET = defineHandler({ handler: async function list() {} });`;
    const root = await createApp({ "app/api/(a)/post/route.ts": list });
    expect(await cli(root, ["routes", "--json"])).toMatchObject({ code: 1, stdout: "" });
  });

  it("fails without Go if there is a route.go", async () => {
    const root = await createApp({ "app/api/user/route.go": "package user\n" });
    const { code, stdout, stderr } = await cli(root, ["routes", "--json"], { PATH: root });
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).toContain('app/api/user/route.go needs Go, but the "go" command was not found.');
  });

  it("handles an app without operations, and a folder that is not an app", async () => {
    const root = await createApp({ "app/api/post/route.ts": "", "lib/x.ts": "" });
    expect(await cli(root, ["routes", "--json"])).toEqual({ code: 0, stdout: "[]\n", stderr: "" });
    expect(await cli(root, ["routes"])).toEqual({ code: 0, stdout: "No operations found.\n", stderr: "" });
    const { code, stdout, stderr } = await cli(join(root, "lib"), ["routes", "--json"]);
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).toContain("has no app or src/app folder.");
  });

  it("works with the script for CI in the docs", async () => {
    const script = join(packageRoot, "../../examples/docs/shared/scripts/check-guards.mjs");
    const check = (input: string) => {
      const { status, stderr } = spawnSync(process.execPath, [script], { input, encoding: "utf8" });
      return { status, stderr };
    };
    const { stdout } = await cli(await createApp(guarded), ["routes", "--json"]);
    expect(check(stdout)).toEqual({ status: 1, stderr: "app/api/post/route.ts:4: post.list has no guard\n" });
    const login = { ...operations[1], operation: "session.login" };
    expect(check(JSON.stringify([operations[0], login, operations[2]]))).toEqual({ status: 0, stderr: "" });
    // The command before the pipe has failed.
    expect(check("").status).toBe(1);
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
    [["gen", "--json"], 'The option "--json" only works with "routes".'],
    [["init", "--json"], 'The option "--json" only works with "routes".'],
    [["routes", "extra"], 'Unexpected argument "extra".'],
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
