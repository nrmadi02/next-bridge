import { existsSync } from "node:fs";
import { readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { run as runCommand } from "./run";
import { findRouteFiles } from "./scan-ts";

/** The Go SDK. It is only published inside the npm package, so Go must never look for it online. */
const SDK = "github.com/nrmadi02/next-bridge/go";
/** Go accepts any version for a module that is replaced by a folder. */
const SDK_VERSION = "v0.0.0";
/** The Go SDK of Next, which Next adds to go.mod itself if the app uses it. */
const NEXT_SDK = "nextjs.org/go";

/** The oldest Go release that still gets security fixes, and the version in go/go.mod. */
const MINIMUM_MINOR = 26;
/**
 * The newest patch with security fixes for each supported Go 1.x release. Update it for every
 * release of next-bridge. Source: https://go.dev/doc/devel/release, read on 2026-12-22, where
 * go1.26.12 and go1.27.5 are both from 2026-12-08.
 */
const SECURITY_PATCHES: Record<number, number> = { 26: 12, 27: 5 };

export type GoModOptions = {
  /** The folder with next.config. */
  root: string;
  /** `turbopack.root` from the Next config, if it is set. Next ignores Go files outside of it. */
  turbopackRoot?: string;
};

export type GoModResult = {
  /** Absolute paths of the go.mod files that were created or changed. */
  changed: string[];
  /** Messages for the user. */
  warnings: string[];
};

/**
 * For `init`: creates go.mod if there is none, and makes the Go SDK available to every route that uses
 * it. Changes nothing if that is already done, or if it fails. Returns undefined if Go is not installed.
 */
export async function setUpGoModule(options: GoModOptions): Promise<GoModResult | undefined> {
  const version = await goVersion();
  if (version === undefined) return undefined;
  const warnings = checkGoVersion(version);

  const { root, sdk, boundary } = await locate(options);
  // Routes may have a go.mod of their own, for example in app/api.
  const folders = (await findRouteFiles(root)).go.map((route) => dirname(join(root, route)));
  const users: string[] = [];
  for (const folder of folders) if (await importsSdk(folder)) users.push(folder);
  // If no route uses the SDK yet, a new one probably goes next to the first one.
  if (users.length === 0) users.push(folders[0] ?? root);

  const changed: string[] = [];
  for (const module of new Set(users.map((folder) => findModule(folder, boundary) ?? root))) {
    const file = join(module, "go.mod");
    // The app may already build without the SDK, so do not leave it half done.
    await restoreOnError([file, join(module, "go.sum")], async () => {
      const exists = existsSync(file);
      if (!exists) {
        await go(module, ["mod", "init", await moduleName(root)], `could not create ${file}`);
        // Go writes its own version, and then the app does not compile with an older one that is also supported.
        await go(module, ["mod", "edit", `-go=1.${MINIMUM_MINOR}.0`], `could not update ${file}`);
      }
      const repaired = await repairNextSdk(module, root);
      if ((await ensureSdk(module, sdk)) || repaired || !exists) changed.push(file);
    });
  }
  return { changed, warnings };
}

async function restoreOnError(files: string[], action: () => Promise<void>): Promise<void> {
  const before = await Promise.all(files.map((file) => (existsSync(file) ? readFile(file) : undefined)));
  try {
    await action();
  } catch (error) {
    for (const [index, file] of files.entries()) {
      const content = before[index];
      if (content) await writeFile(file, content);
      else await rm(file, { force: true });
    }
    throw error;
  }
}

/**
 * For `next dev`, `next build` and `next-go-bridge gen`: checks the Go version and points go.mod to the installed package,
 * whose location changes with pnpm. `download` also fetches the Go modules, because Next does not.
 * Does nothing, and does not need Go, if the app has no route.go.
 */
export async function syncGoModule({
  download,
  ...options
}: GoModOptions & { download: boolean }): Promise<GoModResult> {
  const routes = (await findRouteFiles(resolve(options.root))).go;
  if (routes.length === 0) return { changed: [], warnings: [] };

  const version = await goVersion();
  if (version === undefined) {
    throw new Error(
      `next-bridge: ${routes[0]} needs Go, but the "go" command was not found. ` +
        "Install Go from https://go.dev/dl and make sure that it is in PATH.",
    );
  }
  const warnings = checkGoVersion(version);

  const { root, sdk, boundary } = await locate(options);
  const modules = new Set<string>();
  for (const route of routes) {
    const folder = dirname(join(root, route));
    const module = findModule(folder, boundary);
    // Next also runs routes without the SDK, and those do not need a go.mod.
    if (await importsSdk(folder)) {
      const problem = !module
        ? "there is no go.mod for it"
        : !requiresSdk(await readGoMod(module)) && `${join(module, "go.mod")} does not require it`;
      if (problem) {
        throw new Error(`next-bridge: ${route} imports the Go SDK, but ${problem}. Run "npx next-go-bridge init" to fix this.`);
      }
    }
    if (module) modules.add(module);
  }

  const changed: string[] = [];
  for (const module of modules) {
    const file = join(module, "go.mod");
    const repaired = await repairNextSdk(module, root);
    if ((requiresSdk(await readGoMod(module)) && (await ensureSdk(module, sdk))) || repaired) changed.push(file);
    if (download) {
      await go(
        module,
        ["mod", "download"],
        `could not download the Go modules in ${file}`,
        "Fix the problem above. If a download failed, check the network connection and GOPROXY.",
      );
    }
  }
  return { changed, warnings };
}

// ---------------------------------------------------------------------------
// Go version
// ---------------------------------------------------------------------------

/** For example "go1.27.5". Undefined if Go is not installed. */
async function goVersion(): Promise<string | undefined> {
  try {
    return (await run(process.cwd(), ["env", "GOVERSION"])).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`next-bridge: could not read the Go version.\n${output(error)}`, { cause: error });
  }
}

/** Throws if Next would use a Go version that is too old. Returns warnings. */
export function checkGoVersion(version: string): string[] {
  const match = /^go1\.(\d+)(?:\.(\d+))?/.exec(version);
  // A development build of Go has no comparable version.
  if (!match) return [];
  const minor = Number(match[1]);
  const patch = Number(match[2] ?? 0);
  const name = version.split(" ")[0]!.slice(2);
  if (minor < MINIMUM_MINOR) {
    throw new Error(
      `next-bridge: Go ${name} is too old. next-bridge needs Go 1.${MINIMUM_MINOR} or newer, because older versions ` +
        "do not get security fixes. Install a newer version from https://go.dev/dl. " +
        "Next uses the installed version, even if go.mod or GOTOOLCHAIN selects another one.",
    );
  }
  const secure = SECURITY_PATCHES[minor];
  if (secure === undefined || patch >= secure) return [];
  return [
    `next-bridge: Go ${name} has known security problems, and they become part of your app. ` +
      `Update to Go 1.${minor}.${secure} or newer from https://go.dev/dl.`,
  ];
}

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

/** All results are real paths, because Next rejects a `replace` that goes through a symlink. */
async function locate({ root, turbopackRoot }: GoModOptions) {
  root = await realpath(root);
  // Not the location of this file: npx can run a copy that is not installed in the app.
  const installed = findInstalled(root, "next-go-bridge/go");
  if (!installed) {
    throw new Error(`next-bridge: the next-go-bridge package is not installed in ${root}. Install it, then try again.`);
  }
  const sdk = await realpath(installed);

  // Without turbopackRoot, this is the smallest folder that Next can be using. A go.mod further up
  // belongs to something else.
  const boundary = turbopackRoot
    ? await realpath(resolve(root, turbopackRoot))
    : ancestors(root).find((folder) => isInside(folder, sdk));
  if (!boundary || !isInside(boundary, sdk)) {
    throw new Error(
      `next-bridge: the Go SDK is in ${sdk}, which is outside turbopack.root (${boundary ?? root}), so Next cannot compile it. ` +
        "Set turbopack.root in next.config to a folder that contains both the app and node_modules.",
    );
  }
  return { root, sdk, boundary };
}

/** Finds a Go module in node_modules, like Node finds a package. It may be a symlink. */
function findInstalled(root: string, module: string): string | undefined {
  return ancestors(root)
    .map((folder) => join(folder, "node_modules", module))
    .find((folder) => existsSync(join(folder, "go.mod")));
}

function ancestors(folder: string): string[] {
  const parent = dirname(folder);
  return parent === folder ? [folder] : [folder, ...ancestors(parent)];
}

function isInside(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/** The folder of the nearest go.mod, not further up than `boundary`. */
function findModule(folder: string, boundary: string): string | undefined {
  return ancestors(folder).find((parent) => isInside(boundary, parent) && existsSync(join(parent, "go.mod")));
}

async function importsSdk(folder: string): Promise<boolean> {
  const names = (await readdir(folder)).filter((name) => name.endsWith(".go") && !name.endsWith("_test.go"));
  const sources = await Promise.all(names.map((name) => readFile(join(folder, name), "utf8")));
  return sources.some((source) => source.includes(`"${SDK}"`));
}

/** The part before the slash has a dot, so the name cannot clash with a standard Go package. */
async function moduleName(root: string): Promise<string> {
  let name = basename(root);
  try {
    name = JSON.parse(await readFile(join(root, "package.json"), "utf8")).name || name;
  } catch {
    // The name of the folder is good enough.
  }
  const path = name
    .replace(/^@[^/]*\//, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");
  // Go does not accept a path that ends with v1, because that looks like a version.
  return `example.com/${/^v\d+$/.test(path) ? `app-${path}` : path || "app"}`;
}

// ---------------------------------------------------------------------------
// go.mod
// ---------------------------------------------------------------------------

/** Part of the output of `go mod edit -json`. */
type GoMod = {
  Require?: { Path: string; Indirect?: boolean }[] | null;
  Replace?: { Old: { Path: string; Version?: string }; New: { Path: string; Version?: string } }[] | null;
};

async function readGoMod(module: string, file = join(module, "go.mod")): Promise<GoMod> {
  return JSON.parse(await go(module, ["mod", "edit", "-json", file], `could not read ${file}`));
}

const requiresSdk = (goMod: GoMod): boolean => goMod.Require?.some(({ Path }) => Path === SDK) ?? false;

/** Returns whether go.mod changed. */
async function ensureSdk(module: string, sdk: string): Promise<boolean> {
  const file = join(module, "go.mod");
  const before = await readFile(file, "utf8");

  const edits = sdkEdits(await readGoMod(module), module, sdk);
  if (edits.length > 0) {
    try {
      await go(module, ["mod", "edit", ...edits], `could not update ${file}`);
    } catch (error) {
      // Next loads its config in several processes, and another one may have done the same edit.
      if (sdkEdits(await readGoMod(module), module, sdk).length > 0) throw error;
    }
  }

  // Must come after the `replace`, or Go would look for the SDK online.
  if (!(await isComplete(module))) {
    try {
      await getDependencies(module);
    } catch (error) {
      if (!(await isComplete(module))) throw error;
    }
  }
  return (await readFile(file, "utf8")) !== before;
}

/**
 * Next also points go.mod to its own package, and corrects that after an update. It does so after it
 * loads next.config, but until then no go command works if the old folder is gone.
 */
async function repairNextSdk(module: string, root: string): Promise<boolean> {
  const replace = (await readGoMod(module)).Replace?.find(({ Old }) => Old.Path === NEXT_SDK);
  if (!replace || replace.New.Version || !/[\\/]node_modules[\\/]next[\\/]go[\\/]?$/.test(replace.New.Path)) return false;
  if (existsSync(join(resolve(module, replace.New.Path), "go.mod"))) return false;
  const installed = findInstalled(root, "next/go");
  if (!installed) return false;

  const file = join(module, "go.mod");
  const version = replace.Old.Version ? `@${replace.Old.Version}` : "";
  const target = replacePath(module, await realpath(installed));
  try {
    await go(module, ["mod", "edit", `-replace=${NEXT_SDK}${version}=${target}`], `could not update ${file}`);
  } catch (error) {
    // Another process may have done the same edit.
    const path = (await readGoMod(module)).Replace?.find(({ Old }) => Old.Path === NEXT_SDK)?.New.Path;
    if (path !== target) throw error;
  }
  return true;
}

/** The arguments for `go mod edit` that add the SDK. Empty if go.mod is already correct. */
function sdkEdits(goMod: GoMod, module: string, sdk: string): string[] {
  const edits = requiresSdk(goMod) ? [] : [`-require=${SDK}@${SDK_VERSION}`];
  const replaces = (goMod.Replace ?? []).filter(({ Old }) => Old.Path === SDK);

  // Only a path to an installed package is ours. Another one was chosen by the user.
  const custom = replaces.filter(({ New }) => New.Version || !/(^|[\\/])node_modules[\\/]next-go-bridge[\\/]go[\\/]?$/.test(New.Path));
  if (custom.length > 0) {
    for (const { New } of custom) {
      if (New.Version || existsSync(join(resolve(module, New.Path), "go.mod"))) continue;
      throw new Error(
        `next-bridge: ${join(module, "go.mod")} replaces ${SDK} with ${New.Path}, but there is no Go module in that folder. ` +
          "Correct the path, or remove that replace line to use the installed package.",
      );
    }
    return edits;
  }

  const target = replacePath(module, sdk);
  const correct = replaces.length === 1 && !replaces[0]!.Old.Version && replaces[0]!.New.Path === target;
  // Without a version, this also removes the ones for a specific version.
  return correct ? edits : [...edits, `-replace=${SDK}=${target}`];
}

/** Go only accepts a folder that starts with ./ or ../ */
function replacePath(module: string, folder: string): string {
  const path = relative(module, folder).split(sep).join("/");
  return path.startsWith("../") ? path : `./${path}`;
}

/** Whether go.mod and go.sum have everything that the SDK needs. An update can change that. */
async function isComplete(module: string): Promise<boolean> {
  try {
    await run(module, ["list", "-mod=readonly", "-deps", "-f", "", SDK]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Adds the dependencies of the SDK to go.mod and go.sum, and updates those that are too old for it.
 * `go get` for the SDK would ask the module proxy for it, even with a `replace`. `go mod tidy` fails
 * on folders like [id]. `go list` leaves out indirect dependencies, and `go mod download` then too.
 */
async function getDependencies(module: string): Promise<void> {
  const problem = `could not add the dependencies of the Go SDK to ${join(module, "go.mod")}`;
  const fix = 'Fix the problem above. If a download failed, check the network connection and GOPROXY. Then run "npx next-go-bridge init".';
  const list = (format: string, target: string) => go(module, ["list", "-m", "-mod=mod", "-f", format, target], problem, fix);

  const { Require } = await readGoMod(module, (await list("{{.GoMod}}", SDK)).trim());
  const paths = (Require ?? []).filter(({ Indirect }) => !Indirect).map(({ Path }) => `${Path}@`);
  // The versions that both the app and the SDK accept. Only `all` gives those: for a single module, Go
  // reports the one in go.mod, and `go get` with a version that is too old for the SDK removes the SDK.
  const selected = (await list("{{.Path}}@{{.Version}}", "all")).split(/\r?\n/);
  const versions = selected.filter((module) => paths.some((path) => module.startsWith(path)));
  if (versions.length > 0) await go(module, ["get", ...versions], problem, fix);
  if (!requiresSdk(await readGoMod(module)) || !(await isComplete(module))) throw new Error(`next-bridge: ${problem}. ${fix}`);
}

// ---------------------------------------------------------------------------
// go command
// ---------------------------------------------------------------------------

async function go(cwd: string, args: string[], problem: string, fix = ""): Promise<string> {
  try {
    return await run(cwd, args);
  } catch (error) {
    const lines = [`next-bridge: ${problem}. "go ${args.join(" ")}" failed:`, output(error), fix];
    throw new Error(lines.filter(Boolean).join("\n"), { cause: error });
  }
}

const output = (error: unknown): string =>
  (error as { stderr?: string }).stderr?.trim() || (error instanceof Error ? error.message : String(error));

/** Uses the same Go as Next, which also ignores workspaces and never switches to another toolchain. */
async function run(cwd: string, args: string[]): Promise<string> {
  const timer = setTimeout(() => {
    console.log(`next-bridge: still waiting for "go ${args.join(" ")}" in ${cwd}. It may be downloading Go modules.`);
  }, 5_000).unref();
  const env = { ...process.env, GO111MODULE: "on", GOWORK: "off", GOTOOLCHAIN: "local" };
  try {
    return await runCommand(process.env.TURBOPACK_GO || "go", args, { cwd, env });
  } finally {
    clearTimeout(timer);
  }
}
