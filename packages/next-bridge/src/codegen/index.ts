import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { emit } from "./emit";
import { checkGoVersion } from "./gomod";
import type { Diagnostic, Method, NextOptions, OperationKind, Runtime, ScanResult } from "./ir";
import { run } from "./run";
import { findRouteFiles, scanTs } from "./scan-ts";
import { checkSchemas } from "./schemas";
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
  /**
   * Is filled with the absolute paths of the files, other than routes, that decide which TS schemas the
   * browser can use. If one of them changes, the result can change without a change in a route. Some do
   * not exist, but would be used if they did.
   */
  schemaFiles?: Set<string>;
  /** `typescript.tsconfigPath` of next.config, relative to `root`. */
  tsconfigPath?: string;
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
  schemaFiles = new Set(),
  tsconfigPath,
}: GenerateOptions): Promise<GenerateResult> {
  root = resolve(root);
  const { routes, types, diagnostics: found, watch } = await scan(root, scans);
  // Not part of the scan of a route, because it depends on other files.
  schemaFiles.clear();
  const schemas = await checkSchemas(root, routes.filter(({ runtime }) => runtime === "ts"), schemaFiles, tsconfigPath);
  const diagnostics = sortDiagnostics([...found, ...schemas.diagnostics]);

  if (!diagnostics.some(({ severity }) => severity === "error")) {
    const folder = join(root, ".next-bridge/generated");
    await mkdir(folder, { recursive: true });
    const output = emit({ routes, types }, { basePath, trailingSlash }, schemas.skipped);
    for (const [name, content] of Object.entries(output)) await writeIfChanged(join(folder, name), content);
  }
  return { diagnostics, watch };
}

/** An operation in the output of `next-go-bridge routes --json`. */
export type Operation = {
  /** "notes.create", as in `api.notes.create`. */
  operation: string;
  method: Method;
  /** Without `basePath`: "/api/notes/[id]". */
  path: string;
  runtime: Runtime;
  kind: OperationKind;
  /** `guard` of `RouteIR`, or null if there is none. */
  guard: string | null;
  /** Relative to the folder with next.config. */
  file: string;
  line: number;
};

/** Finds the operations of an app without generating anything, sorted by path and method. */
export async function listOperations(root: string): Promise<{ operations: Operation[]; diagnostics: Diagnostic[] }> {
  const { routes, diagnostics } = await scan(resolve(root));
  const operations = routes.map(({ namespace, name, method, path, runtime, kind, guard = null, source }) => ({
    operation: [...namespace, name].join("."),
    method,
    path,
    runtime,
    kind,
    guard,
    file: source.file,
    line: source.line,
  }));
  operations.sort((a, b) => compare(a.path, b.path) || compare(a.method, b.method));
  return { operations, diagnostics: sortDiagnostics(diagnostics) };
}

const compare = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);

const sortDiagnostics = (diagnostics: Diagnostic[]) =>
  diagnostics.sort((a, b) => compare(a.file, b.file) || a.line - b.line);

/** Scans all routes and checks them against each other. */
async function scan(root: string, scans?: Map<string, ScanResult>): Promise<Omit<ScanResult, "version">> {
  const files = await findRouteFiles(root);
  const [go, ts] = scans
    ? await scanEach(root, files, scans)
    : await Promise.all([scanGo(root, files.go), scanTs(root, files.ts)]);
  const routes = [...go.routes, ...ts.routes];
  const diagnostics = [...go.diagnostics, ...ts.diagnostics, ...validate(routes, [...files.go, ...files.ts])];
  return { routes, types: go.types, diagnostics, watch: go.watch };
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
    if (folder === dirname(folder)) {
      throw new Error(
        `next-bridge: the Go scanner was not found above ${start}. If next-bridge was just updated, restart "next dev".`,
      );
    };
  }
}
