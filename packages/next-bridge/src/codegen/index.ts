import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { emit } from "./emit";
import { checkGoVersion } from "./gomod";
import type { Diagnostic, NextOptions, ScanResult } from "./ir";
import { findRouteFiles, scanTs } from "./scan-ts";
import { validate } from "./validate";

export type * from "./ir";

export type GenerateOptions = {
  /** The folder with next.config. */
  root: string;
  /**
   * Scans to reuse, by route file. Routes that are not in it are scanned and added. The caller
   * removes the routes that changed. Without it, everything is scanned.
   */
  scans?: Map<string, ScanResult>;
} & Partial<NextOptions>;

export type GenerateResult = {
  /** Sorted by file and line. If one of them is an error, nothing was written. */
  diagnostics: Diagnostic[];
  /** Folders of local Go packages that the routes import, relative to `root`. */
  watch: string[];
};

/**
 * Scans the routes of an app and writes `.next-bridge/generated`. Problems in the scanned code are
 * returned as diagnostics. It only throws if it cannot run, for example because Go is not installed.
 */
export async function generate({
  root,
  basePath = "",
  trailingSlash = false,
  scans,
}: GenerateOptions): Promise<GenerateResult> {
  root = resolve(root);
  const files = await findRouteFiles(root);
  const [go, ts] = scans
    ? await scanEach(root, files, scans)
    : await Promise.all([scanGo(root, files.go), scanTs(root, files.ts)]);
  const routes = [...go.routes, ...ts.routes];
  const diagnostics = [...go.diagnostics, ...ts.diagnostics, ...validate(routes)].sort(
    (a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1),
  );

  if (!diagnostics.some(({ severity }) => severity === "error")) {
    const folder = join(root, ".next-bridge/generated");
    await mkdir(folder, { recursive: true });
    const output = emit({ routes, types: go.types }, { basePath, trailingSlash });
    for (const [name, content] of Object.entries(output)) await writeIfChanged(join(folder, name), content);
  }
  return { diagnostics, watch: go.watch };
}

/** Scans every route on its own, because a scan of several routes does not tell what belongs to which. */
async function scanEach(
  root: string,
  files: { go: string[]; ts: string[] },
  scans: Map<string, ScanResult>,
): Promise<[go: ScanResult, ts: ScanResult]> {
  const missing = (list: string[]) => list.filter((file) => !scans.has(file));
  const go = missing(files.go);
  if (go.length > 0) {
    const scanner = await buildScanner(join(root, ".next-bridge/cache"), go[0]!);
    const next = async () => {
      for (let file = go.shift(); file; file = go.shift()) scans.set(file, await runScanner(scanner, root, [file]));
    };
    // Not Promise.all, so that nothing is added to `scans` after an error.
    const workers = await Promise.allSettled(Array.from({ length: Math.min(8, availableParallelism()) }, next));
    for (const worker of workers) if (worker.status === "rejected") throw worker.reason;
  }
  await Promise.all(missing(files.ts).map(async (file) => scans.set(file, await scanTs(root, [file]))));
  const [mergedGo, ts] = [files.go, files.ts].map((list) => merge(list.map((file) => scans.get(file)!)));
  // The order of the Go scanner. `generate` keeps it for diagnostics on the same line.
  const key = ({ code, message, hint }: Diagnostic) => [code, message, hint].join("\0");
  mergedGo!.diagnostics.sort((a, b) => (key(a) < key(b) ? -1 : 1));
  return [mergedGo!, ts!];
}

/** Gives the same result as one scan of all routes. */
function merge(scans: ScanResult[]): ScanResult {
  // Routes that share a type report the same problems in it.
  const diagnostics = new Map(scans.flatMap((scan) => scan.diagnostics).map((item) => [JSON.stringify(item), item]));
  return {
    version: 1,
    routes: scans.flatMap((scan) => scan.routes),
    types: Object.assign({}, ...scans.map((scan) => scan.types)),
    diagnostics: [...diagnostics.values()],
    watch: [...new Set(scans.flatMap((scan) => scan.watch))].sort(),
  };
}

/** Readers never see a half-written file, and watchers are not woken up for nothing. */
async function writeIfChanged(file: string, content: string): Promise<void> {
  if (existsSync(file) && (await readFile(file, "utf8")) === content) return;
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content);
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

// ---------------------------------------------------------------------------
// Go scanner
// ---------------------------------------------------------------------------

async function scanGo(root: string, files: string[]): Promise<ScanResult> {
  if (files.length === 0) return { version: 1, routes: [], types: {}, diagnostics: [], watch: [] };
  return runScanner(await buildScanner(join(root, ".next-bridge/cache"), files[0]!), root, files);
}

type Scanner = { scanner: string; goRoot: string };

async function runScanner({ scanner, goRoot }: Scanner, root: string, files: string[]): Promise<ScanResult> {
  // The scanner runs "go list", which must be the same Go that Next compiles the routes with.
  const env = { ...process.env, GOTOOLCHAIN: "local", PATH: [join(goRoot, "bin"), process.env.PATH].join(delimiter) };
  return JSON.parse(await run(scanner, [], { cwd: root, env, input: JSON.stringify({ root, files }) }));
}

/**
 * For `init`: the scanner is also the packages driver of the editor. Later, every scan of a Go route
 * compiles it if needed.
 */
export async function prepareScanner(root: string): Promise<void> {
  await buildScanner(join(resolve(root), ".next-bridge/cache"), "The editor support");
}

/**
 * Compiles the scanner, unless `cache` has a binary made from the same source by the same Go version.
 * `route` is only named in the error for a missing Go installation.
 */
async function buildScanner(cache: string, route: string): Promise<Scanner> {
  const source = findScannerSource();
  // The settings of the app are not meant for the scanner. The package may also be inside a Go
  // workspace or a Git repository that the go command would otherwise take into account.
  // Like Next, use TURBOPACK_GO if it is set and never switch to another toolchain.
  const env = { ...process.env, GOWORK: "off", CGO_ENABLED: "0", GOTOOLCHAIN: "local" };
  const go = async (args: string[], extra: Partial<NodeJS.ProcessEnv> = {}) => {
    try {
      return await run(process.env.TURBOPACK_GO || "go", args, { cwd: source, env: { ...env, ...extra } });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      throw new Error(
        `next-bridge: ${route} needs Go, but the "go" command was not found. ` +
          "Install Go from https://go.dev/dl and make sure that it is in PATH.",
        { cause: error },
      );
    }
  };

  // GOOS and GOARCH may be set for a deployment, but the scanner runs on this machine.
  const target = await go(["env", "GOVERSION", "GOHOSTOS", "GOHOSTARCH"]);
  const [version, GOOS, GOARCH] = target.trim().split(/\r?\n/);
  checkGoVersion(version!);
  const goRoot = (await go(["env", "GOROOT"])).trim();
  const hash = createHash("sha256").update(target);
  const names = (await readdir(source, { recursive: true }))
    .filter((name) => /\.go$|^go\.(mod|sum)$/.test(name) && !/_test\.go$|^testdata\b/.test(name))
    .sort();
  for (const name of names) {
    const content = await readFile(join(source, name));
    hash.update(`${name}\0${content.length}\0`).update(content);
  }

  const binary = join(cache, `go-scanner-${hash.digest("hex").slice(0, 16)}`);
  if (existsSync(binary)) return { scanner: binary, goRoot };

  await mkdir(cache, { recursive: true });
  const temporary = join(cache, `${randomUUID()}.tmp`);
  try {
    await go(["build", "-mod=readonly", "-trimpath", "-buildvcs=false", "-o", temporary, "."], { GOOS, GOARCH });
    await rename(temporary, binary);
  } finally {
    await rm(temporary, { force: true });
  }
  for (const name of await readdir(cache)) {
    const file = join(cache, name);
    if (/^go-scanner-[0-9a-f]{16}$/.test(name) && file !== binary) await rm(file, { force: true });
  }
  return { scanner: binary, goRoot };
}

/** The package root is two folders up from both src/codegen and dist/codegen, but not from a shared chunk. */
function findScannerSource(): string {
  const start = dirname(fileURLToPath(import.meta.url));
  for (let folder = start; ; folder = dirname(folder)) {
    const source = join(folder, "go-scanner");
    if (existsSync(join(source, "go.mod"))) return source;
    if (folder === dirname(folder)) throw new Error(`next-bridge: the Go scanner was not found above ${start}.`);
  }
}

const children = new Set<ChildProcess>();

/** `next dev` can stop at any time, and compiling the scanner takes a while. */
function stopChildren(): void {
  for (const child of children) child.kill();
}

/** Returns stdout. The error for a non-zero exit code contains stderr. */
function run(
  command: string,
  args: string[],
  { input = "", ...options }: { cwd: string; env?: NodeJS.ProcessEnv; input?: string },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, options);
    if (children.size === 0) process.on("exit", stopChildren);
    children.add(child);
    const finished = () => {
      children.delete(child);
      if (children.size === 0) process.off("exit", stopChildren);
    };
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", (error) => {
      finished();
      reject(error);
    });
    child.on("close", (code, signal) => {
      finished();
      if (code === 0) return resolve(Buffer.concat(stdout).toString());
      const output = Buffer.concat(stderr).toString().trim();
      reject(new Error(`next-bridge: "${[command, ...args].join(" ")}" failed (${signal ?? `exit code ${code}`}).\n${output}`));
    });
    // A process that exits early closes its input. The exit code tells why.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
