import { execFile } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { checkGoVersion, setUpGoModule, syncGoModule } from "../../src/codegen/gomod";
import { packageRoot, removeTemporaryFolders, temporaryFolder } from "./helpers";

const SDK = "github.com/nrmadi02/next-bridge/go";
const VALIDATOR = "github.com/go-playground/validator/v10";
const run = promisify(execFile);

const sdkRoute = `package route

import (
	"context"
	"net/http"

	bridge "${SDK}"
)

type Request struct{}

type Response struct{}

func hello(ctx context.Context, r Request) (Response, error) { return Response{}, nil }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(hello)(w, r) }
`;
const plainRoute = `package route

import "net/http"

func GET(w http.ResponseWriter, r *http.Request) {}
`;

// Serves the modules that this machine already has, and records what Go asks for. Other modules come
// from the real proxy: a new machine, as in CI, does not have the old versions that some tests use.
let proxy: Server;
let requests: string[] = [];
let modules: string;

beforeAll(async () => {
  for (const module of ["go", "go-scanner"]) await run("go", ["-C", join(packageRoot, module), "mod", "download"]);
  const { stdout } = await run("go", ["env", "GOMODCACHE"]);
  const upstream = (await run("go", ["env", "GOPROXY"])).stdout.trim().split(/[,|]/).find((url) => url.startsWith("http"));
  proxy = createServer((request, response) => {
    requests.push(request.url!);
    const file = join(stdout.trim(), "cache/download", decodeURIComponent(request.url!));
    if (existsSync(file)) createReadStream(file).pipe(response);
    else if (upstream && !request.url!.includes("nrmadi02")) response.writeHead(302, { location: upstream + request.url! }).end();
    else response.writeHead(404).end("not found");
  });
  modules = await temporaryFolder();
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
}, 120_000);

beforeEach(() => {
  requests = [];
  vi.stubEnv("GOPROXY", `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);
  vi.stubEnv("GONOSUMDB", "*");
  vi.stubEnv("GOFLAGS", "-modcacherw");
  vi.stubEnv("GOMODCACHE", modules);
});

afterEach(() => {
  vi.unstubAllEnvs();
  // The SDK is not published, so no test may ask for it.
  expect(requests.filter((url) => url.includes("nrmadi02"))).toEqual([]);
});

afterAll(async () => {
  proxy.close();
  await removeTemporaryFolders();
});

/** Installs a copy of the SDK as pnpm does: a real folder, and a symlink in node_modules. */
async function install(root: string, store: string): Promise<void> {
  const target = join(root, "node_modules/.pnpm", store, "node_modules/next-go-bridge");
  await cp(join(packageRoot, "go"), join(target, "go"), { recursive: true });
  const link = join(root, "node_modules/next-go-bridge");
  await rm(link, { force: true });
  await symlink(target, link);
}

async function write(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
}

async function createApp(route = sdkRoute): Promise<string> {
  const root = await temporaryFolder();
  await install(root, "next-go-bridge@1");
  await write(join(root, "package.json"), JSON.stringify({ name: "@acme/my app" }));
  await write(join(root, "app/api/post/[id]/route.go"), route);
  return root;
}

const goMod = (root: string) => readFile(join(root, "go.mod"), "utf8");
const pnpmPath = (version: number) => `./node_modules/.pnpm/next-go-bridge@${version}/node_modules/next-go-bridge/go`;

async function compile(root: string): Promise<void> {
  await run("go", ["build", "-mod=readonly", "-o", join(await temporaryFolder(), "out"), "route.go"], {
    cwd: join(root, "app/api/post/[id]"),
    env: { ...process.env, GOPROXY: "off", GOTOOLCHAIN: "local" },
  });
}

/** Runs a function and expects that it does not write to go.mod or go.sum. */
async function expectUntouched(root: string, action: () => Promise<{ changed: string[] } | undefined>): Promise<void> {
  const read = () =>
    Promise.all(
      ["go.mod", "go.sum"].map(async (name) => {
        const file = join(root, name);
        return existsSync(file) ? [await readFile(file, "utf8"), (await stat(file, { bigint: true })).mtimeNs] : undefined;
      }),
    );
  const before = await read();
  expect((await action())?.changed).toEqual([]);
  expect(await read()).toEqual(before);
}

describe("setUpGoModule", { timeout: 60_000 }, () => {
  it("creates a go.mod that compiles, and changes nothing the second time", async () => {
    const root = await createApp();
    expect(await setUpGoModule({ root })).toMatchObject({ changed: [join(root, "go.mod")] });
    const text = await goMod(root);
    expect(text).toContain("module example.com/my-app\n");
    // Not the version of this machine, which other machines may not have.
    expect(text).toContain("\ngo 1.26.0\n");
    expect(text).toContain(`replace ${SDK} => ${pnpmPath(1)}\n`);
    await compile(root);

    requests = [];
    await expectUntouched(root, () => setUpGoModule({ root }));
    await expectUntouched(root, () => syncGoModule({ root, download: true }));
    expect(requests).toEqual([]);
  });

  it("keeps what is already in go.mod, including newer versions and other replacements", async () => {
    const root = await createApp();
    await write(join(root, "local/go.mod"), "module example.com/local\n\ngo 1.21\n");
    await write(
      join(root, "go.mod"),
      `module example.com/shop // the shop

go 1.21

require (
	example.com/local v1.2.3 // why we need it
	golang.org/x/text v0.3.0
)

exclude ${VALIDATOR} v10.0.1

replace example.com/local v1.2.3 => ./local
`,
    );
    await setUpGoModule({ root });
    const text = await goMod(root);
    expect(text).toContain("module example.com/shop // the shop\n");
    expect(text).toContain("example.com/local v1.2.3 // why we need it\n");
    expect(text).toContain(`exclude ${VALIDATOR} v10.0.1\n`);
    expect(text).toMatch(/example\.com\/local v1\.2\.3 => \.\/local\n/);
    // The SDK needs newer versions of these two.
    expect(text).toContain("\ngo 1.26.0\n");
    expect(text).not.toContain("golang.org/x/text v0.3.0");
    await compile(root);
  });

  it("does not downgrade a dependency that the SDK also uses", async () => {
    const root = await createApp();
    // A release that does not exist anywhere else, so nothing has to be downloaded.
    const { stdout } = await run("go", ["-C", join(packageRoot, "go"), "list", "-m", "-f", "{{.Dir}}", VALIDATOR], {
      env: { ...process.env, GOMODCACHE: undefined, GOPROXY: "off", GOFLAGS: "" },
    });
    await run("cp", ["-R", stdout.trim(), join(root, "validator")]);
    await run("chmod", ["-R", "u+w", join(root, "validator")]);
    await write(
      join(root, "go.mod"),
      `module example.com/a\n\ngo 1.26.0\n\nrequire ${VALIDATOR} v10.99.0\n\nreplace ${VALIDATOR} v10.99.0 => ./validator\n`,
    );
    await setUpGoModule({ root });
    expect(await goMod(root)).toContain(`${VALIDATOR} v10.99.0`);
    await compile(root);
  });

  it("updates a dependency that is too old for the SDK", async () => {
    const root = await createApp();
    const { stdout } = await run("go", ["-C", join(packageRoot, "go"), "list", "-m", "-f", "{{.Version}}", VALIDATOR]);
    const old = join(await temporaryFolder(), "validator");
    await write(join(old, "go.mod"), `module ${VALIDATOR}\n\ngo 1.21\n`);
    await write(join(old, "validator.go"), "package validator\n");
    await write(
      join(root, "go.mod"),
      `module example.com/a\n\ngo 1.24.0\n\nrequire ${VALIDATOR} v10.22.0\n\nreplace ${VALIDATOR} v10.22.0 => ${old}\n`,
    );
    await setUpGoModule({ root });
    expect(await goMod(root)).toContain(`${SDK} v0.0.0`);
    expect(await goMod(root)).toContain(`${VALIDATOR} ${stdout.trim()}`);
    await compile(root);
    await expectUntouched(root, () => setUpGoModule({ root }));

    // An update of next-bridge can need a newer one too.
    await run("go", ["-C", root, "mod", "edit", `-require=${VALIDATOR}@v10.22.0`]);
    await syncGoModule({ root, download: true });
    expect(await goMod(root)).toContain(`${SDK} v0.0.0`);
    expect(await goMod(root)).toContain(`${VALIDATOR} ${stdout.trim()}`);
  });

  it("sets up every module whose routes use the SDK, and only those", async () => {
    const root = await createApp();
    const other = join(root, "app/api/other");
    await write(join(other, "go.mod"), "module example.com/other\n\ngo 1.26.0\n");
    await write(join(other, "route.go"), sdkRoute);
    const plain = join(root, "app/api/a");
    await write(join(plain, "go.mod"), "module example.com/plain\n\ngo 1.26.0\n");
    await write(join(plain, "route.go"), plainRoute);
    const result = await setUpGoModule({ root });
    expect(result!.changed.sort()).toEqual([join(other, "go.mod"), join(root, "go.mod")].sort());
    expect(await goMod(plain)).toBe("module example.com/plain\n\ngo 1.26.0\n");
    expect((await syncGoModule({ root, download: true })).changed).toEqual([]);
  });

  it("creates a go.mod for a package that is named like a version", async () => {
    const root = await createApp();
    await write(join(root, "package.json"), `{ "name": "v1" }`);
    await setUpGoModule({ root });
    expect(await goMod(root)).toContain("module example.com/app-v1\n");
  });

  it("uses the go.mod of a monorepo, and none from outside of it", async () => {
    const outside = await temporaryFolder();
    await write(join(outside, "go.mod"), "module example.com/outside\n\ngo 1.26.0\n");
    const repo = join(outside, "repo");
    const root = join(repo, "apps/web");
    await write(join(root, "app/api/post/[id]/route.go"), sdkRoute);
    await install(repo, "next-go-bridge@1");

    expect((await setUpGoModule({ root }))?.changed).toEqual([join(root, "go.mod")]);
    expect(await goMod(root)).toContain(`=> ../../${pnpmPath(1).slice(2)}\n`);
    await compile(root);

    await rm(join(root, "go.mod"));
    await rm(join(root, "go.sum"));
    await write(join(repo, "go.mod"), "module example.com/repo\n\ngo 1.26.0\n");
    expect((await setUpGoModule({ root }))?.changed).toEqual([join(repo, "go.mod")]);
    expect(await goMod(repo)).toContain(`=> ${pnpmPath(1)}\n`);
    expect(existsSync(join(root, "go.mod"))).toBe(false);
    await compile(root);
    expect(await goMod(outside)).toBe("module example.com/outside\n\ngo 1.26.0\n");
  });

  it("can be run again after a failed download", async () => {
    const root = await createApp();
    const working = process.env.GOPROXY;
    vi.stubEnv("GOMODCACHE", await temporaryFolder());
    vi.stubEnv("GOPROXY", "off");
    await expect(setUpGoModule({ root })).rejects.toThrow(
      new RegExp(`dependencies of the Go SDK to ${join(root, "go.mod")}[^]*GOPROXY=off[^]*npx next-go-bridge init`),
    );
    // Nothing is left half done.
    expect(existsSync(join(root, "go.mod"))).toBe(false);
    await write(join(root, "go.mod"), "module example.com/a\n\ngo 1.26.0\n");
    await expect(setUpGoModule({ root })).rejects.toThrow();
    expect(await goMod(root)).toBe("module example.com/a\n\ngo 1.26.0\n");
    expect(existsSync(join(root, "go.sum"))).toBe(false);

    vi.stubEnv("GOPROXY", working);
    await setUpGoModule({ root });
    await compile(root);
  });

  it("returns undefined without Go", async () => {
    const root = await createApp();
    vi.stubEnv("TURBOPACK_GO", join(root, "missing-go"));
    expect(await setUpGoModule({ root })).toBeUndefined();
    expect(existsSync(join(root, "go.mod"))).toBe(false);
  });

  it("says when the package is not installed or outside turbopack.root", async () => {
    const root = await temporaryFolder();
    await expect(setUpGoModule({ root })).rejects.toThrow(`not installed in ${root}`);
    await write(join(root, ".pnp.cjs"), "");
    await mkdir(join(root, "packages/web"), { recursive: true });
    await expect(setUpGoModule({ root: join(root, "packages/web") })).rejects.toThrow(`Add "nodeLinker: node-modules" to ${join(root, ".yarnrc.yml")}`);
    await rm(join(root, ".pnp.cjs"));

    await install(root, "next-go-bridge@1");
    const app = join(root, "app-folder");
    await mkdir(app);
    await expect(setUpGoModule({ root: app, turbopackRoot: app })).rejects.toThrow("Set turbopack.root in next.config");
    expect(existsSync(join(app, "go.mod"))).toBe(false);
    await setUpGoModule({ root: app, turbopackRoot: root });
  });
});

describe("syncGoModule", { timeout: 60_000 }, () => {
  it("follows the package when it moves, and gets new dependencies", async () => {
    const root = await createApp();
    await setUpGoModule({ root });
    await rm(join(root, "node_modules/.pnpm"), { recursive: true });
    await install(root, "next-go-bridge@2");
    const moved = join(root, pnpmPath(2));
    // An update of the package that needs another module. The scanner uses it, so it is available.
    await run("go", ["-C", moved, "mod", "edit", "-require=golang.org/x/sync@v0.25.0"]);
    await write(join(moved, "extra.go"), 'package bridge\n\nimport _ "golang.org/x/sync/errgroup"\n');

    const result = await syncGoModule({ root, download: false });
    expect(result.changed).toEqual([join(root, "go.mod")]);
    expect(await goMod(root)).toContain(`=> ${pnpmPath(2)}\n`);
    expect((await goMod(root)).match(/^replace/gm)).toHaveLength(1);
    expect(await goMod(root)).toContain("golang.org/x/sync v0.25.0");
    await compile(root);
    await expectUntouched(root, () => syncGoModule({ root, download: false }));
  });

  it("repairs a go.sum that misses an entry after an update in the same folder", async () => {
    const root = await createApp();
    await setUpGoModule({ root });
    await writeFile(join(root, "go.sum"), "");
    await syncGoModule({ root, download: false });
    await compile(root);
  });

  it("replaces a symlink, an absolute path and a replacement for one version", async () => {
    const root = await createApp();
    await setUpGoModule({ root });
    const correct = await goMod(root);
    const paths = ["./node_modules/next-go-bridge/go", join(root, pnpmPath(1))];
    for (const replace of [...paths.map((path) => `${SDK}=${path}`), `${SDK}@v0.0.0=${paths[0]}`]) {
      await run("go", ["-C", root, "mod", "edit", `-dropreplace=${SDK}`, `-replace=${replace}`]);
      await syncGoModule({ root, download: false });
      expect(await goMod(root)).toBe(correct);
    }
  });

  it("restores a missing replacement before Go can look for the SDK online", async () => {
    const root = await createApp();
    await setUpGoModule({ root });
    await run("go", ["-C", root, "mod", "edit", `-dropreplace=${SDK}`]);
    await syncGoModule({ root, download: true });
    expect(await goMod(root)).toContain(`=> ${pnpmPath(1)}\n`);
  });

  it("repairs the path to Next's own Go SDK after an update of Next", async () => {
    const root = await createApp();
    await setUpGoModule({ root });
    const next = (version: string) => join(root, "node_modules/.pnpm", version, "node_modules/next");
    await write(join(next("next@2"), "go/go.mod"), "module nextjs.org/go\n\ngo 1.21\n");
    await symlink(next("next@2"), join(root, "node_modules/next"));
    const old = "./node_modules/.pnpm/next@1/node_modules/next/go";
    await run("go", ["-C", root, "mod", "edit", "-require=nextjs.org/go@v0.0.0", `-replace=nextjs.org/go=${old}`]);

    expect((await syncGoModule({ root, download: true })).changed).toEqual([join(root, "go.mod")]);
    expect(await goMod(root)).toContain("nextjs.org/go => ./node_modules/.pnpm/next@2/node_modules/next/go\n");
    await expectUntouched(root, () => syncGoModule({ root, download: true }));

    // A folder that the user chose stays, also if it is wrong.
    await run("go", ["-C", root, "mod", "edit", "-replace=nextjs.org/go=./missing"]);
    await expect(syncGoModule({ root, download: true })).rejects.toThrow("missing");
    expect(await goMod(root)).toContain("nextjs.org/go => ./missing\n");
  });

  it("keeps a folder that the user chose, and reports it if it is gone", async () => {
    const root = await createApp();
    await cp(join(packageRoot, "go"), join(root, "fork"), { recursive: true });
    await setUpGoModule({ root });
    await run("go", ["-C", root, "mod", "edit", `-replace=${SDK}=./fork`]);
    await expectUntouched(root, () => syncGoModule({ root, download: true }));
    await expectUntouched(root, () => setUpGoModule({ root }));

    await rename(join(root, "fork"), join(root, "fork2"));
    await expect(syncGoModule({ root, download: true })).rejects.toThrow(
      `${join(root, "go.mod")} replaces ${SDK} with ./fork, but there is no Go module in that folder.`,
    );
  });

  it("downloads modules only if asked to", async () => {
    const root = await createApp();
    await setUpGoModule({ root });
    vi.stubEnv("GOMODCACHE", await temporaryFolder());
    await expectUntouched(root, () => syncGoModule({ root, download: true }));
    await compile(root);

    vi.stubEnv("GOMODCACHE", await temporaryFolder());
    vi.stubEnv("GOPROXY", "off");
    await expect(syncGoModule({ root, download: true })).rejects.toThrow(join(root, "go.mod"));
  });

  it("works in several processes at once", async () => {
    const root = await createApp();
    await setUpGoModule({ root });
    await rm(join(root, "node_modules/.pnpm"), { recursive: true });
    await install(root, "next-go-bridge@2");
    await writeFile(join(root, "go.sum"), "");
    await Promise.all(Array.from({ length: 8 }, () => syncGoModule({ root, download: true })));
    expect(await goMod(root)).toContain(`=> ${pnpmPath(2)}\n`);
    await compile(root);
  });

  it("does not need Go, go.mod or the package without route.go", async () => {
    const root = await temporaryFolder();
    await write(join(root, "app/api/post/route.ts"), "");
    vi.stubEnv("TURBOPACK_GO", join(root, "missing-go"));
    expect(await syncGoModule({ root, download: true })).toEqual({ changed: [], warnings: [] });
    await write(join(root, "app/api/go/route.go"), sdkRoute);
    await expect(syncGoModule({ root, download: true })).rejects.toThrow("app/api/go/route.go needs Go");
  });

  it("leaves apps alone whose Go routes do not use the SDK", async () => {
    const root = await createApp(plainRoute);
    expect((await syncGoModule({ root, download: true })).changed).toEqual([]);
    expect(existsSync(join(root, "go.mod"))).toBe(false);
    await write(join(root, "go.mod"), "module example.com/a\ngo 1.21\n");
    await expectUntouched(root, () => syncGoModule({ root, download: true }));
  });

  it("tells to run init if a route uses the SDK without it", async () => {
    const root = await createApp();
    const route = "app/api/post/[id]/route.go";
    await expect(syncGoModule({ root, download: false })).rejects.toThrow(
      `${route} imports the Go SDK, but there is no go.mod for it. Run "npx next-go-bridge init"`,
    );
    vi.stubEnv("npm_config_user_agent", "bun/1.4.0 npm/? node/v26.3.0 darwin arm64");
    await write(join(root, "go.mod"), "module example.com/a\n\ngo 1.26.0\n");
    await expect(syncGoModule({ root, download: false })).rejects.toThrow(
      `${join(root, "go.mod")} does not require it. Run "bunx next-go-bridge init"`,
    );
  });

  it("names the go.mod that does not parse", async () => {
    const root = await createApp();
    await write(join(root, "go.mod"), "modul x\n");
    await expect(syncGoModule({ root, download: false })).rejects.toThrow(`could not read ${join(root, "go.mod")}`);
  });
});

describe("with real package managers", { timeout: 60_000 }, () => {
  /** A package with the real SDK but without npm dependencies, so that no registry is needed. */
  async function pack(version: string): Promise<string> {
    const folder = await temporaryFolder();
    await cp(join(packageRoot, "go"), join(folder, "go"), { recursive: true });
    await write(join(folder, "package.json"), JSON.stringify({ name: "next-go-bridge", version, files: ["go"] }));
    await run("npm", ["pack", "--offline"], { cwd: folder });
    return join(folder, `next-go-bridge-${version}.tgz`);
  }

  it.each([
    ["npm", ["install", "--offline", "--no-audit", "--no-fund"]],
    ["pnpm", ["add", "--offline"]],
  ])("follows an installation and an update by %s", async (command, args) => {
    const root = await temporaryFolder();
    await write(join(root, "package.json"), JSON.stringify({ name: "web", private: true }));
    await write(join(root, "app/api/post/[id]/route.go"), sdkRoute);

    await run(command, [...args, await pack("1.0.0")], { cwd: root });
    await setUpGoModule({ root });
    const first = await goMod(root);
    await compile(root);

    await run(command, [...args, await pack("2.0.0")], { cwd: root });
    const { changed } = await syncGoModule({ root, download: true });
    await compile(root);
    if (command === "npm") {
      expect(first).toContain(`${SDK} => ./node_modules/next-go-bridge/go\n`);
      expect(changed).toEqual([]);
    } else {
      expect(first).toMatch(/ => \.\/node_modules\/\.pnpm\/\S+\/node_modules\/next-go-bridge\/go\n/);
      expect(changed).toEqual([join(root, "go.mod")]);
    }
  });
});

describe("checkGoVersion", () => {
  it("rejects versions below the minimum of the SDK", async () => {
    const { stdout } = await run("go", ["-C", join(packageRoot, "go"), "mod", "edit", "-json"]);
    const [, minor] = JSON.parse(stdout).Go.split(".");
    expect(() => checkGoVersion(`go1.${minor - 1}.99`)).toThrow(`needs Go 1.${minor} or newer`);
    expect(() => checkGoVersion(`go1.${minor}`)).not.toThrow();
  });

  it("warns about missing security patches", () => {
    expect(checkGoVersion("go1.26.11")).toEqual([expect.stringContaining("Go 1.26.11 has known security problems")]);
    expect(checkGoVersion("go1.26.11")[0]).toContain("Go 1.26.12 or newer");
    expect(checkGoVersion("go1.27rc1")).toHaveLength(1);
    expect(checkGoVersion("go1.27.4 X:jsonv2")).toHaveLength(1);
    for (const version of ["go1.26.12", "go1.27.5", "go1.27.6", "go1.28.0", "devel go1.29-abc123"]) {
      expect(checkGoVersion(version)).toEqual([]);
    }
  });
});
