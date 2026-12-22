import { chmod, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { edit, removeTemporaryFolders, temporaryFolder, tsc, writeTsconfig } from "../codegen/helpers";
import {
  BUILD,
  createGoApp,
  createTsApp,
  exited,
  generated,
  installPackage,
  loadConfig,
  removePackage,
  run,
  start,
  stopProcesses,
  tsRoute,
  write,
} from "./helpers";

beforeAll(installPackage, 60_000);

afterAll(async () => {
  stopProcesses();
  await Promise.all([removePackage(), removeTemporaryFolders()]);
});

const esm = `import { withNextBridge } from "next-go-bridge/config";\n`;

describe("next.config", { timeout: 60_000, concurrent: true }, () => {
  const cases: [name: string, files: Record<string, string>][] = [
    ["object in .mjs", { "next.config.mjs": `${esm}export default withNextBridge({ basePath: "/docs" });` }],
    ["function in .mjs", { "next.config.mjs": `${esm}export default withNextBridge((phase, { defaultConfig }) => ({ basePath: phase === "${BUILD}" && defaultConfig.images ? "/docs" : "" }));` }],
    ["async function in .mjs", { "next.config.mjs": `${esm}export default withNextBridge(async () => ({ basePath: "/docs" }));` }],
    ["promise in .mjs", { "next.config.mjs": `${esm}export default withNextBridge(Promise.resolve({ basePath: "/docs" }));` }],
    [
      "ESM .js",
      { "package.json": `{ "type": "module" }`, "next.config.js": `${esm}export default withNextBridge({ basePath: "/docs" });` },
    ],
    [
      "CommonJS .js",
      { "next.config.js": `const { withNextBridge } = require("next-go-bridge/config");\nmodule.exports = withNextBridge({ basePath: "/docs" });` },
    ],
    [
      ".ts, which Next compiles to CommonJS",
      { "next.config.ts": `import type { NextConfig } from "next";\n${esm}const config: NextConfig = { basePath: "/docs" };\nexport default withNextBridge(config);` },
    ],
    [
      ".ts in a package with type module",
      { "package.json": `{ "type": "module" }`, "next.config.ts": `${esm}export default withNextBridge(async () => ({ basePath: "/docs" }));` },
    ],
  ];

  it.each(cases)("%s", async (_name, files) => {
    const root = await createTsApp(files);
    const next = loadConfig(root, BUILD);
    expect(await exited(next), next.output()).toBe(0);
    expect(next.output()).toBe('loaded {"basePath":"/docs"}\n');
    expect(await generated(root, "manifest.client.ts")).toContain('basePath: "/docs"');
    expect(await generated(root)).toContain("post: {");
  });

  it("works with the type stripping of Node.js", async () => {
    const root = await createTsApp({
      "package.json": `{ "type": "module" }`,
      "next.config.ts": `${esm}export default withNextBridge({ basePath: "/docs" as string });`,
    });
    const next = loadConfig(root, BUILD, { env: { __NEXT_NODE_NATIVE_TS_LOADER_ENABLED: "true" } });
    expect(await exited(next), next.output()).toBe(0);
    expect(await generated(root, "manifest.client.ts")).toContain('basePath: "/docs"');
  });

  it("has types that match those of Next", async () => {
    const root = await createTsApp({
      "next.config.ts": `import type { NextConfig } from "next";
import { withNextBridge } from "next-go-bridge/config";
const config: NextConfig = { basePath: "/docs" };
export default withNextBridge(config);
withNextBridge();
withNextBridge({ experimental: { goRoutes: true } });
withNextBridge((phase, { defaultConfig }) => ({ ...defaultConfig, basePath: phase }));
withNextBridge(async (phase: string) => ({ ...config, assetPrefix: phase }));
withNextBridge(Promise.resolve(config));
withNextBridge(withNextBridge(config));
// @ts-expect-error
withNextBridge({ basePath: 1 });
// @ts-expect-error
withNextBridge(() => ({ basePath: 1 }));
`,
    });
    await writeTsconfig(root);
    const tsconfig = JSON.parse(await readFile(join(root, "tsconfig.json"), "utf8"));
    await writeFile(join(root, "tsconfig.json"), JSON.stringify({ ...tsconfig, include: ["next.config.ts"] }));
    expect(await tsc(root)).toEqual([]);
  });

  it.each(["phase-production-server", "phase-export", "phase-test", "phase-info"])(
    "only returns the config in %s",
    async (phase) => {
      // There is no Go in PATH, and Go routes are not even enabled.
      const root = await createTsApp({
        "app/api/user/route.go": "package user\n",
        "next.config.mjs": `${esm}export default withNextBridge({ basePath: "/docs" });`,
      });
      const next = loadConfig(root, phase, { env: { PATH: root } });
      expect(await exited(next), next.output()).toBe(0);
      expect(next.output()).toBe('loaded {"basePath":"/docs"}\n');
      expect(existsSync(join(root, ".next-bridge"))).toBe(false);
    },
  );
});

describe("next-go-bridge gen", { timeout: 60_000, concurrent: true }, () => {
  const gen = (root: string) => start([join(root, "node_modules/next-go-bridge/dist/cli/index.js"), "gen"], root);

  it("generates by itself, with the options of the wrapped config", async () => {
    const config = `${esm}export default withNextBridge(async () => ({ basePath: "/docs", trailingSlash: true }));`;
    const root = await createTsApp({ "next.config.mjs": config });
    const cli = gen(root);
    expect(await exited(cli), cli.output()).toBe(0);
    expect(cli.output()).toBe("Generated .next-bridge/generated\n");
    expect(await generated(root, "manifest.client.ts")).toContain('basePath: "/docs",\n  trailingSlash: true,');
    expect(await readdir(join(root, ".next-bridge"))).toEqual(["generated"]);
  });

  it("reports errors itself", async () => {
    const root = await createTsApp({
      "next.config.mjs": `${esm}export default withNextBridge({});`,
      "app/api/post/route.ts": tsRoute(""),
    });
    const cli = gen(root);
    expect(await exited(cli)).toBe(1);
    expect(cli.output()).toMatch(/^error: app\/api\/post\/route\.ts:2: .+\n {2}\S.+\nnext-bridge: .+ was not updated/);
  });
});

describe("next build", { timeout: 300_000, concurrent: true }, () => {
  const nextBuild = (root: string) => start([join(root, "node_modules/next/dist/bin/next"), "build"], root);

  it("stops with the errors in the routes, and keeps the last output", async () => {
    const root = await createGoApp();
    expect(await exited(loadConfig(root, BUILD))).toBe(0);
    const before = await generated(root);
    expect(before).toContain("title: string");
    await edit(root, "internal/blog/blog.go", "Title     string", "Title     Missing");
    const next = nextBuild(root);
    expect(await exited(next)).toBe(1);
    expect(next.output()).toMatch(/next-bridge: the code could not be generated.*\nerror: internal\/blog\/blog\.go:\d+: undefined: Missing/);
    expect(await generated(root)).toBe(before);
  });

  it("stops if Go routes are not enabled in Next", async () => {
    const root = await createGoApp({ "next.config.mjs": `${esm}export default withNextBridge({});` });
    const next = nextBuild(root);
    expect(await exited(next)).toBe(1);
    expect(next.output()).toMatch(/next-bridge: app\/api\/\S+route\.go is a Go route, but .*`experimental: \{ goRoutes: true \}`/);
    expect(existsSync(join(root, ".next-bridge"))).toBe(false);
  });

  it("stops if Go is not installed", async () => {
    const root = await createGoApp();
    const next = loadConfig(root, BUILD, { env: { PATH: root } });
    expect(await exited(next)).toBe(1);
    expect(next.output()).toContain('needs Go, but the "go" command was not found');
  });

  it("generates once, although Next loads the config several times and in several processes", async () => {
    const root = await createGoApp({
      "next.config.mjs": `import { fork } from "node:child_process";
import config from "./wrapped.mjs";
export default async (phase, context) => {
  await Promise.all([config(phase, context), config(phase, context)]);
  // Next checks for a webpack config without waiting for the result.
  if (config(phase, context).experimental?.goRoutes !== true) throw new Error("not synchronous");
  if (!process.send) {
    const child = fork("./next.config.mjs", { cwd: import.meta.dirname });
    await new Promise((resolve) => child.on("exit", resolve));
  }
  return config(phase, context);
};
if (process.send) {
  await config("${BUILD}", { defaultConfig: {} });
  process.disconnect();
}
`,
      "wrapped.mjs": `import { withNextBridge } from "next-go-bridge/config";
export default withNextBridge({ experimental: { goRoutes: true } });`,
    });
    // The current folder is the root, because next.config does not call withNextBridge itself.
    const bin = await temporaryFolder();
    const log = join(bin, "log");
    const { stdout: go } = await run("which", ["go"]);
    await writeFile(join(bin, "go"), `#!/bin/sh\necho "$*" >> "${log}"\nexec "${go.trim()}" "$@"\n`);
    await chmod(join(bin, "go"), 0o755);
    const code = `require("next/dist/server/config").default("${BUILD}", ${JSON.stringify(root)}).catch((e) => { console.error(e); process.exitCode = 1; })`;
    const next = start(["-e", code], root, { NODE_ENV: "production", PATH: `${bin}:${process.env.PATH}` });
    expect(await exited(next), next.output()).toBe(0);
    const calls = (await readFile(log, "utf8")).split("\n");
    expect(calls.filter((call) => call === "mod download")).toHaveLength(1);
    expect(calls.filter((call) => call === "env GOVERSION GOHOSTOS GOHOSTARCH")).toHaveLength(1);
  });

  it("downloads the Go modules if the module cache is empty", async () => {
    const root = await createGoApp();
    // The real SDK, which has dependencies.
    await edit(root, "go.mod", "../go-sdk", "./node_modules/next-go-bridge/go");
    await rm(join(root, "app/api"), { recursive: true });
    await write(root, {
      "app/api/hello/[id]/route.go": `package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Request struct {
	ID string \`path:"id"\`
}

type Response struct {
	Greeting string \`json:"greeting"\`
}

func hello(ctx context.Context, r Request) (Response, error) { return Response{}, nil }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(hello)(w, r) }
`,
    });
    const { stdout } = await run("go", ["env", "GOMODCACHE"]);
    const cache = join(await temporaryFolder(), "mod");
    await mkdir(cache);
    const next = loadConfig(root, BUILD, {
      env: {
        GOMODCACHE: cache,
        GOPROXY: `file://${stdout.trim()}/cache/download`,
        GONOSUMDB: "*",
        GOFLAGS: "-modcacherw",
      },
    });
    expect(await exited(next), next.output()).toBe(0);
    expect(await readdir(join(cache, "github.com/go-playground"))).toContain("validator");
    expect(await generated(root)).toContain("greeting: string");
  });
});

