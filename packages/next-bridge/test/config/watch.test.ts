import { cp, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type GenerateOptions, generate } from "../../src/codegen/index";
import { Watcher } from "../../src/config/watch";
import { edit, removeTemporaryFolders } from "../codegen/helpers";
import {
  createGoApp,
  createTsApp,
  generated,
  installPackage,
  removePackage,
  tsRoute,
  until,
  write,
} from "./helpers";

// Records which routes each call scans, by app.
const scanned = vi.hoisted(() => new Map<string, string[][]>());
/** Runs before `generate` returns, by app. */
const afterGenerate = vi.hoisted(() => new Map<string, () => Promise<void>>());
vi.mock("../../src/codegen/index", async (original) => {
  const module = await original<typeof import("../../src/codegen/index")>();
  return {
    ...module,
    generate: async (options: GenerateOptions) => {
      const before = new Set(options.scans?.keys());
      const result = await module.generate(options);
      await afterGenerate.get(options.root)?.();
      const added = [...(options.scans?.keys() ?? [])].filter((file) => !before.has(file));
      scanned.set(options.root, [...(scanned.get(options.root) ?? []), added.sort()]);
      return result;
    },
  };
});

const watchers: Watcher[] = [];
const messages: string[] = [];

beforeAll(installPackage, 60_000);

beforeEach(() => {
  messages.length = 0;
  for (const method of ["log", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => void messages.push(args.join(" ")));
  }
});

afterEach(() => {
  for (const watcher of watchers.splice(0)) watcher.close();
  vi.restoreAllMocks();
});

afterAll(() => Promise.all([removePackage(), removeTemporaryFolders()]));

async function watchApp(root: string, interval = true): Promise<Watcher> {
  const watcher = new Watcher({ root, goRoutes: true });
  watchers.push(watcher);
  await watcher.update();
  if (!interval) return watcher;
  // Like `startWatcher`, for changes that the system does not report.
  const timer = setInterval(() => void watcher.update(), 2_000);
  onTestFinished(() => clearInterval(timer));
  return watcher;
}

/** A full scan would not write anything, so the incremental result is the same. */
async function expectSameAsFullScan(root: string): Promise<void> {
  // The files are not written at the same moment.
  await watchers.at(-1)!.update();
  const files = ["types.d.ts", "manifest.client.ts", "manifest.server.ts", "manifest.validators.ts"].map((name) =>
    join(root, ".next-bridge/generated", name),
  );
  const times = () => Promise.all(files.map(async (file) => (await stat(file, { bigint: true })).mtimeNs));
  const before = await times();
  expect((await generate({ root })).diagnostics.filter(({ severity }) => severity === "error")).toEqual([]);
  expect(await times()).toEqual(before);
}

const goPost = "app/api/go/posts/[id]/route.go";
const blog = "internal/blog/blog.go";

describe("changes", { timeout: 300_000 }, () => {
  it("gets every kind of change from the file system, without looking again after a while", async () => {
    const root = await createGoApp();
    await watchApp(root, false);
    // Until the system reports changes in the folders that were just added.
    await sleep(500);

    await edit(root, goPost, "package route", "package route // changed");
    await until(() => scanned.get(root)!.length > 1);
    await edit(root, blog, 'json:"title"', 'json:"headline"');
    await until(async () => (await generated(root)).includes("headline: string"));

    // Many editors save a file like this.
    const file = join(root, blog);
    await writeFile(`${file}~`, (await readFile(file, "utf8")).replace('json:"headline"', 'json:"heading"'));
    await rename(`${file}~`, file);
    await until(async () => (await generated(root)).includes("heading: string"));

    await edit(root, "app/api/ts/relay/route.ts", "function send(", "function forward(");
    await until(async () => (await generated(root)).includes("forward: Operation"));

    // New folders, with a pause in which only the outer one exists.
    await mkdir(join(root, "app/api/ts/fresh"));
    await sleep(500);
    await mkdir(join(root, "app/api/ts/fresh/inner"));
    await cp(join(root, "app/api/ts/relay/route.ts"), join(root, "app/api/ts/fresh/inner/route.ts"));
    await until(async () => (await generated(root)).includes("fresh: {"));
    await rm(join(root, "app/api/ts/fresh"), { recursive: true });
    await until(async () => !(await generated(root)).includes("fresh: {"));
    expect(messages).toEqual([]);
  });

  it("scans only the routes that a change affects", async () => {
    // The other three Go routes import both packages in internal.
    const plain = "app/api/go/plain/route.go";
    const root = await createGoApp({
      [plain]: `package route

import (
	"context"
	"net/http"

	"example.com/both/internal/blog"
	bridge "github.com/nrmadi02/next-bridge/go"
)

func latest(ctx context.Context, req bridge.Empty) (blog.Post, error) { return blog.Post{}, nil }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(latest)(w, r) }
`,
    });
    const watcher = await watchApp(root);
    const all = scanned.get(root)![0]!;
    expect(all.length).toBeGreaterThan(4);
    expect(messages).toEqual([]);
    await expectSameAsFullScan(root);
    scanned.set(root, []);

    // A package outside app/api that three of the Go routes import.
    await edit(root, "internal/shop/shop.go", "package shop", "package shop // changed");
    await until(() => scanned.get(root)!.length > 0);
    expect(all.filter((file) => file.endsWith(".go"))).toEqual([plain, goPost, "app/api/go/posts/route.go", "app/api/go/updates/route.go"]);
    expect(scanned.get(root)).toEqual([[goPost, "app/api/go/posts/route.go", "app/api/go/updates/route.go"]]);
    await expectSameAsFullScan(root);
    scanned.set(root, []);

    // A package that all of them use.
    await edit(root, blog, 'json:"title"', 'json:"headline"');
    await until(async () => (await generated(root)).includes("headline: string"));
    await watcher.update();
    expect(scanned.get(root)).toEqual([[plain, goPost, "app/api/go/posts/route.go", "app/api/go/updates/route.go"]]);
    await expectSameAsFullScan(root);
    scanned.set(root, []);

    // One TS route.
    await edit(root, "app/api/ts/relay/route.ts", "function send(", "function forward(");
    await until(async () => (await generated(root)).includes("forward: Operation"));
    await watcher.update();
    expect(scanned.get(root)).toEqual([["app/api/ts/relay/route.ts"]]);
    await expectSameAsFullScan(root);
    expect(messages).toEqual([]);
  });

  it("keeps the types while Go code is broken, and says it once", async () => {
    const root = await createGoApp();
    await watchApp(root);
    const before = await generated(root);

    await edit(root, blog, "Title     string", "Title     Missing");
    await until(() => messages.length > 0);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/^error: internal\/blog\/blog\.go:\d+: undefined: Missing\n[^]*\nnext-bridge: kept the previous types/);
    expect(await generated(root)).toBe(before);

    // Another change does not repeat it.
    scanned.set(root, []);
    await edit(root, "app/api/ts/relay/route.ts", "function send(", "function forward(");
    await until(() => scanned.get(root)!.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(messages).toHaveLength(1);
    expect(await generated(root)).toBe(before);

    await edit(root, blog, "Title     Missing", "Title     int");
    await until(async () => (await generated(root)).includes("title: number"));
    expect(await generated(root)).toContain("forward: Operation");
    await until(() => messages.length > 1);
    expect(messages[1]).toBe("next-bridge: the errors are fixed, and the types are up to date.");
    await expectSameAsFullScan(root);
  });

  it("reports the same problems as a full scan", async () => {
    const root = await createGoApp();
    await edit(root, blog, "Title     string", "Title     Missing");
    await edit(root, blog, "Total int ", "Total Unknown; Extra int64 ");
    await edit(root, "app/api/ts/relay/route.ts", "async function send(", "async function (");
    const { diagnostics, watch } = await generate({ root });
    expect(new Set(diagnostics.map(({ file }) => file))).toEqual(new Set([blog, "app/api/ts/relay/route.ts"]));
    expect(await generate({ root, scans: new Map() })).toEqual({ diagnostics, watch });
  });

  it("drops a warning of a route that is gone or no longer has it", async () => {
    const root = await createGoApp();
    await edit(root, blog, "Total int ", "Total int64 ");
    const watcher = await watchApp(root);
    expect(messages.join()).toContain("warning: internal/blog/blog.go");
    messages.length = 0;
    await edit(root, blog, "Total int64 ", "Total int ");
    await edit(root, blog, "Title     string", "Title     int");
    await until(async () => (await generated(root)).includes("title: number"));
    await watcher.update();
    expect(messages).toEqual([]);
  });

  it("finds new, renamed, and deleted routes, also in dynamic folders", async () => {
    const root = await createGoApp();
    await watchApp(root);
    const route = await readFile(join(root, goPost), "utf8");

    await write(root, { "app/api/fresh/[id]/route.go": route });
    await until(async () => (await generated(root)).includes("fresh: {"));
    await expectSameAsFullScan(root);

    await rename(join(root, "app/api/fresh"), join(root, "app/api/renamed"));
    await until(async () => (await generated(root)).includes("renamed: {"));
    expect(await generated(root)).not.toContain("fresh: {");
    await expectSameAsFullScan(root);

    // The folders [id] and [slug] differ in the manifest, and then the Go code does not match.
    await rename(join(root, "app/api/renamed/[id]"), join(root, "app/api/renamed/[slug]"));
    await until(() => messages.length > 0);
    expect(messages[0]).toContain("app/api/renamed/[slug]/route.go");
    await edit(root, "app/api/renamed/[slug]/route.go", 'path:"id"', 'path:"slug"');
    await until(async () => (await generated(root, "manifest.client.ts")).includes('name: "slug"'));

    await rm(join(root, "app/api/renamed"), { recursive: true });
    await until(async () => !(await generated(root)).includes("renamed: {"));
    await expectSameAsFullScan(root);
  });

  it("finds a package that is created after the route that imports it", async () => {
    const root = await createGoApp();
    await watchApp(root);
    const source = await readFile(join(root, blog), "utf8");
    await edit(root, goPost, "example.com/both/internal/blog", "example.com/both/internal/later/blog");
    await until(() => messages.length > 0);
    await write(root, { "internal/later/blog/blog.go": source.replaceAll('json:"title"', 'json:"later"') });
    await until(async () => (await generated(root)).includes("later: string"));
    await expectSameAsFullScan(root);
  });

  it("gets the last state after many saves in different ways", async () => {
    const root = await createGoApp();
    await watchApp(root);
    const file = join(root, blog);
    const source = await readFile(file, "utf8");
    for (let index = 0; index <= 40; index++) {
      const text = source.replaceAll('json:"title"', `json:"title${index}"`);
      if (index % 3 === 0) {
        await writeFile(file, text);
      } else if (index % 3 === 1) {
        // Write a temporary file, then rename it.
        await writeFile(`${file}.tmp`, text);
        await rename(`${file}.tmp`, file);
      } else {
        // Move the original away first, and write in two steps.
        await rename(file, `${file}~`);
        await writeFile(file, text.slice(0, 100));
        await writeFile(file, text);
        await rm(`${file}~`);
      }
      await new Promise((resolve) => setTimeout(resolve, (index * 7) % 40));
    }
    await until(async () => (await generated(root)).includes("title40: string"));
    await expectSameAsFullScan(root);
  });

  it("notices a change in the files that schemas are imported from", async () => {
    const root = await createTsApp({
      "tsconfig.json": "{}",
      "app/api/post/route.ts": `import { defineHandler } from "next-go-bridge/server";
import { createBody } from "@/schemas/post";
export const POST = defineHandler({ body: createBody, handler: async function create() { return 1; } });
`,
    });
    const validators = () => generated(root, "manifest.validators.ts");
    // Without the interval, to see that the file system reports it.
    await watchApp(root, false);
    await sleep(500);
    expect(messages.join()).toContain('imports "@/schemas/post", which was not found');
    expect(await validators()).not.toContain("schema1");
    const scans = () => scanned.get(root)!.flat();
    expect(scans()).toEqual(["app/api/post/route.ts"]);

    // The alias, then a file in a folder that did not exist.
    await write(root, { "tsconfig.json": '{ "compilerOptions": { "paths": { "@/*": ["./*"] } } }' });
    await write(root, { "schemas/post.ts": 'import { z } from "zod";\nexport { createBody } from "./body";\n' });
    await write(root, { "schemas/body.ts": 'import { z } from "zod";\nexport const createBody = z.object({});\n' });
    await until(async () => (await validators()).includes("body: schema1"));
    await expectSameAsFullScan(root);

    // A file that is only imported indirectly.
    messages.length = 0;
    await edit(root, "schemas/body.ts", "export", 'import "server-only";\nexport');
    await until(async () => !(await validators()).includes("schema1"));
    await until(() => messages.length > 0);
    expect(messages[0]).toMatch(/^info: app\/api\/post\/route\.ts:3: [^]*schemas\/body\.ts imports "server-only"/);
    await expectSameAsFullScan(root);

    await edit(root, "schemas/body.ts", 'import "server-only";\n', "");
    await until(async () => (await validators()).includes("body: schema1"));
    await expectSameAsFullScan(root);
    // The route itself was read only once.
    expect(scans()).toEqual(["app/api/post/route.ts"]);
    // Nothing is generated while nothing changes.
    const { length } = scanned.get(root)!;
    await watchers.at(-1)!.update();
    expect(scanned.get(root)).toHaveLength(length);
  });

  it("generates again if a schema file changes while the code is generated", async () => {
    const root = await createTsApp({
      "app/api/post/route.ts": `import { defineHandler } from "next-go-bridge/server";
import { createBody } from "./schema";
export const POST = defineHandler({ body: createBody, handler: async function create() { return 1; } });
`,
      "app/api/post/schema.ts": "export const createBody = {} as any;\n",
    });
    const watcher = await watchApp(root, false);
    expect(await generated(root, "manifest.validators.ts")).toContain("schema1");
    afterGenerate.set(root, async () => {
      afterGenerate.delete(root);
      await edit(root, "app/api/post/schema.ts", "export", 'import "server-only";\nexport');
    });
    await edit(root, "app/api/post/schema.ts", "export", "\nexport");
    await watcher.update();
    expect(afterGenerate.has(root)).toBe(false);
    await watcher.update();
    expect(await generated(root, "manifest.validators.ts")).not.toContain("schema1");
  });

  it("generates again if only the generated code is deleted", async () => {
    const root = await createTsApp();
    await watchApp(root);
    await rm(join(root, ".next-bridge/generated"), { recursive: true });
    await until(async () => (await generated(root)).includes("list: Operation"));
  });

  it("tries again after a problem that is not in the files", async () => {
    const root = await createGoApp();
    const go = join(root, "missing-go");
    vi.stubEnv("TURBOPACK_GO", go);
    onTestFinished(() => void vi.unstubAllEnvs());
    await watchApp(root);
    expect(messages.join("\n")).toContain("needs Go");
    vi.unstubAllEnvs();
    await until(async () => (await generated(root)) !== "");
    expect(messages.filter((message) => message.includes("needs Go"))).toHaveLength(1);
  });

  it("notices a change of go.mod", async () => {
    const root = await createGoApp();
    await watchApp(root);
    const goMod = await readFile(join(root, "go.mod"), "utf8");
    await writeFile(join(root, "go.mod"), goMod.replace(/^require .*$/m, ""));
    await until(() => messages.length > 0);
    expect(messages[0]).toContain('does not require it. Run "npx next-go-bridge init" to fix this.');
    await writeFile(join(root, "go.mod"), goMod);
    await until(() => messages.length > 1);
    expect(messages[1]).toContain("the errors are fixed");
  });

  it.each(["app", "src/app"])("starts without routes, and finds a new %s/api", async (app) => {
    const root = await createTsApp({ [`${app}/page.tsx`]: "" });
    if (app === "src/app") await rm(join(root, "app"), { recursive: true });
    else await rm(join(root, "app/api"), { recursive: true });
    await watchApp(root);
    expect(await generated(root)).toContain("interface Api {}");
    await write(root, { [`${app}/api/first/route.ts`]: tsRoute("list") });
    await until(async () => (await generated(root)).includes("first: {"));
    // The folder is watched by now, so this does not depend on the parent.
    await write(root, { [`${app}/api/deep/er/route.ts`]: tsRoute("list") });
    await until(async () => (await generated(root)).includes("deep: {"));
    await rm(join(root, app, "api"), { recursive: true });
    await until(async () => (await generated(root)).includes("interface Api {}"));
    await write(root, { [`${app}/api/again/route.ts`]: tsRoute("list") });
    await until(async () => (await generated(root)).includes("again: {"));
  });

  it("explains how to enable Go routes when the first one is added", async () => {
    const root = await createTsApp();
    const watcher = new Watcher({ root, goRoutes: false });
    watchers.push(watcher);
    await watcher.update();
    expect(messages).toEqual([]);
    const before = await generated(root);
    await write(root, { "app/api/user/route.go": "package user\n" });
    await until(() => messages.length > 0);
    expect(messages[0]).toMatch(/^next-bridge: app\/api\/user\/route\.go is a Go route, but/);
    expect(await generated(root)).toBe(before);
  });
});
