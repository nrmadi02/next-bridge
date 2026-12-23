import { type FSWatcher, existsSync, statSync, watch } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { formatDiagnostic } from "../cli/gen";
import { generate } from "../codegen/index";
import type { ScanResult } from "../codegen/ir";
import { findRouteFiles } from "../codegen/scan-ts";
import { type BuildOptions, prepareGo } from "./build";
import { Lock } from "./lock";

/**
 * How often to refresh the lock, or to try to get it. It is also how soon a change is found that the
 * file system does not report: in linked folders, in new folders outside `app/api`, and on
 * drives that are shared with a container.
 */
const INTERVAL = 2_000;
/** How long to wait after a problem outside the code, such as a failed download, before trying again. */
const RETRY_AFTER = 10_000;
/** An editor changes several files, or one file in several steps. */
const DEBOUNCE = 20;
/** On Linux, Node does not reliably report changes in subfolders, so every folder is watched separately. */
const watchesSubfolders = () => process.platform === "darwin" || process.platform === "win32";

/**
 * For `next dev`. Generates the code, and again after every change, until the process ends. Resolves
 * after the first time. If another process already does this for the same app, it only waits for
 * that, and takes over when the other process stops. Errors are printed.
 */
export async function startWatcher(options: BuildOptions): Promise<void> {
  const lock = new Lock(join(options.root, ".next-bridge/watch.lock"));
  let watcher: Watcher | undefined;

  const step = async () => {
    const held = lock.hold();
    // "taken" while there is a watcher means that .next-bridge was deleted, with the generated code.
    if (held !== "kept") {
      watcher?.close();
      watcher = held ? new Watcher(options) : undefined;
    }
    if (!watcher) return;
    await watcher.update();
    lock.markReady();
  };
  // Not awaited, so that the lock is also refreshed while the scanner is compiled.
  const timer = setInterval(() => void step().catch(report), INTERVAL);
  timer.unref();
  process.on("exit", () => lock.release());

  try {
    for (await step(); !watcher && !lock.isReady(); await step()) await sleep(50);
  } catch (error) {
    // For example if the folder is read-only. The app may still work.
    report(error);
  }
}

let reported = "";

/** Prints a problem once, not again after every change to another file. */
function report(problem: unknown): void {
  const text =
    typeof problem === "string"
      ? problem
      : problem instanceof Error && problem.message.startsWith("next-bridge: ")
        ? problem.message
        : `next-bridge: ${(problem as Error)?.stack ?? problem}`;
  if (text !== reported) console.error(text);
  reported = text;
}

/** What a route depended on when it was scanned. */
type Input = { folders: string[]; state: string };

export class Watcher {
  private readonly scans = new Map<string, ScanResult>();
  private readonly inputs = new Map<string, Input>();
  /** Filled by `generate`: what decides which schemas the browser can use. Some do not exist. */
  private readonly schemaFiles = new Set<string>();
  /** The states of these files before the last time that the code was generated. */
  private schemaStates = new Map<string, string>();
  private readonly watchers = new Map<string, { watcher: FSWatcher; inode: number }>();
  /** The Go routes and go.mod files that `prepareGo` has seen. Undefined if it failed. */
  private prepared: string | undefined;
  /** Prints the result of the last round. */
  private outcome: (() => void) | undefined;
  private failed = false;
  /** When to try again, although no file changed. */
  private retryAt = Infinity;
  /** Whether the generated files exist, unless someone deleted them. */
  private written = false;
  private started = false;
  private running: Promise<void> | undefined;
  private outdated = false;
  private closed = false;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly options: BuildOptions) {}

  /** Generates the code if something changed since the last time. Never rejects. */
  update(): Promise<void> {
    this.outdated = true;
    this.running ??= this.run().finally(() => (this.running = undefined));
    return this.running;
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    for (const { watcher } of this.watchers.values()) watcher.close();
    this.watchers.clear();
  }

  private async run(): Promise<void> {
    while (this.outdated && !this.closed) {
      this.outdated = false;
      try {
        await this.check();
      } catch (error) {
        this.retryAt = Date.now() + RETRY_AFTER;
        this.outcome = () => this.fail(error);
      }
    }
    // Not after every round, because a file can be incomplete or disappear while it is saved.
    if (!this.closed) this.outcome?.();
    this.outcome = undefined;
  }

  private fail(problem: unknown): void {
    this.failed = true;
    report(problem);
  }

  /**
   * Compares the files on disk with the last scan of each route. What the file system reports is
   * only a reason to look, because it differs between systems and editors.
   */
  private async check(): Promise<void> {
    const { root, basePath, trailingSlash, tsconfigPath } = this.options;
    const started = Date.now();
    const files = await findRouteFiles(root);
    const all = [...files.go, ...files.ts];
    const disk = new Disk();

    const changed: string[] = [];
    for (const file of all) {
      const input = this.inputs.get(file);
      if (!input || input.state !== (await disk.stateOf(join(root, file), input.folders))) changed.push(file);
    }
    const removed = [...this.inputs.keys()].filter((file) => !all.includes(file));
    for (const file of [...changed, ...removed]) this.scans.delete(file);
    for (const file of removed) this.inputs.delete(file);
    // Before the code is generated, so that a change in the meantime is found in the next round.
    const schemaStates = await statesOfFiles(this.schemaFiles);
    const schemasChanged = [...schemaStates].some(([file, state]) => state !== this.schemaStates.get(file));
    this.watch(files);
    // Without any route, the first round still has to generate the empty client.
    const deleted = this.written && !existsSync(join(root, ".next-bridge/generated/types.d.ts"));
    const isCurrent = changed.length === 0 && removed.length === 0 && !schemasChanged && !deleted;
    if (isCurrent && this.started && Date.now() < this.retryAt) return;
    this.started = true;
    this.retryAt = Infinity;

    // Before the scan, so that a change during the scan is found in the next round.
    for (const file of changed) {
      const folders = this.inputs.get(file)?.folders ?? (file.endsWith(".go") ? [dirname(join(root, file))] : []);
      this.inputs.set(file, { folders, state: await disk.stateOf(join(root, file), folders) });
    }

    const scanned = files.go.filter((file) => !this.scans.has(file));
    try {
      const modules = await Promise.all(files.go.map((file) => disk.module(dirname(join(root, file)))));
      const go = JSON.stringify([files.go, modules]);
      if (go !== this.prepared) {
        this.prepared = undefined;
        await prepareGo(this.options, false);
        this.prepared = go;
      }
      const { diagnostics } = await generate({ root, basePath, trailingSlash, tsconfigPath, scans: this.scans, schemaFiles: this.schemaFiles });
      const failed = diagnostics.some(({ severity }) => severity === "error");
      this.written ||= !failed;
      this.outcome = () => this.print(diagnostics.map(formatDiagnostic), failed);
    } finally {
      for (const file of scanned) {
        const scan = this.scans.get(file);
        if (!scan) continue;
        const folders = await dependencies(root, file, scan);
        // A folder that was not known before the scan may have changed during the scan.
        const incomplete = await disk.changedSince(folders, started);
        if (incomplete) this.outdated = true;
        this.inputs.set(file, { folders, state: incomplete ? "" : await disk.stateOf(join(root, file), folders) });
      }
      this.schemaStates = schemaStates;
      // A file that was not known before may have changed after it was read. The scans are reused.
      if ([...this.schemaFiles].some((file) => !schemaStates.has(file))) this.outdated = true;
      this.watch(files);
    }
  }

  private print(lines: string[], failed: boolean): void {
    if (failed) {
      this.fail([...lines, "next-bridge: kept the previous types because of the errors above."].join("\n"));
      return;
    }
    if (lines.length > 0) report(lines.join("\n"));
    else reported = "";
    if (this.failed) console.log("next-bridge: the errors are fixed, and the types are up to date.");
    this.failed = false;
  }

  /** Watches the folders that matter now. */
  private watch(files: { go: string[]; folders: string[] }): void {
    if (this.closed) return;
    const { root } = this.options;
    const app = existsSync(join(root, "app")) ? join(root, "app") : join(root, "src/app");
    const api = join(app, "api");
    // The parents, to notice a new app/api.
    const folders = new Set([root, dirname(app), app]);
    for (const file of files.go) {
      for (const folder of this.inputs.get(file)?.folders ?? []) {
        folders.add(folder);
        const module = findModule(folder);
        if (module) folders.add(module);
      }
    }
    for (const file of this.schemaFiles) folders.add(existingParent(file));
    const recursive = watchesSubfolders();
    if (!recursive) for (const folder of files.folders) folders.add(join(root, folder));
    const wanted = new Map(
      [...folders].filter((folder) => !recursive || !isBelow(folder, api)).map((folder) => [folder, false]),
    );
    wanted.set(api, recursive);

    for (const [folder, { watcher, inode }] of this.watchers) {
      // A deleted folder that exists again is another folder.
      if (wanted.has(folder) && inodeOf(folder) === inode) continue;
      watcher.close();
      this.watchers.delete(folder);
    }
    let added = false;
    for (const [folder, recursive] of wanted) {
      const inode = inodeOf(folder);
      if (inode === undefined || this.watchers.has(folder)) continue;
      try {
        const watcher = watch(folder, { recursive, persistent: false }, () => this.schedule());
        // For example if the folder is deleted. The next round finds out.
        watcher.on("error", () => {
          watcher.close();
          if (this.watchers.get(folder)?.watcher === watcher) this.watchers.delete(folder);
        });
        this.watchers.set(folder, { watcher, inode });
        added = true;
      } catch {
        // For example the limit of watched folders on Linux. INTERVAL still applies.
      }
    }
    // The system only starts to report changes a moment later.
    if (added) this.schedule(100);
  }

  private schedule(delay = DEBOUNCE): void {
    if (this.closed) return;
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.update();
    }, delay).unref();
  }
}

/** The state of files on disk. Every folder is read once, so all routes see the same state. */
class Disk {
  private readonly folders = new Map<string, Promise<{ state: string; changed: number }>>();
  private readonly modules = new Map<string, Promise<string>>();

  async stateOf(file: string, folders: string[]): Promise<string> {
    // Only the Go scanner looks at other files.
    if (!file.endsWith(".go")) return stateOfFile(file);
    const states = folders.map(async (folder) => {
      const [{ state }, module] = await Promise.all([this.folder(folder), this.module(folder)]);
      return [folder, state, module];
    });
    return JSON.stringify(await Promise.all(states));
  }

  async changedSince(folders: string[], time: number): Promise<boolean> {
    const states = await Promise.all(folders.map((folder) => this.folder(folder)));
    // The clock of a shared drive can be ahead, which would never end.
    return states.some(({ changed }) => changed >= time && changed <= Date.now());
  }

  /** The state of the go.mod that applies to a folder. */
  module(folder: string): Promise<string> {
    const module = findModule(folder);
    if (!module) return Promise.resolve("");
    let state = this.modules.get(module);
    if (!state) {
      const files = ["go.mod", "go.sum"].map((name) => stateOfFile(join(module, name)));
      this.modules.set(module, (state = Promise.all(files).then((states) => [module, ...states].join())));
    }
    return state;
  }

  private folder(folder: string): Promise<{ state: string; changed: number }> {
    let result = this.folders.get(folder);
    if (!result) this.folders.set(folder, (result = readGoFolder(folder)));
    return result;
  }
}

async function readGoFolder(folder: string): Promise<{ state: string; changed: number }> {
  const names = (await readdir(folder).catch(() => [])).filter(isGoSource).sort();
  let changed = 0;
  const states = names.map(async (name) => {
    const stats = await stat(join(folder, name)).catch(() => undefined);
    changed = Math.max(changed, stats?.mtimeMs ?? 0, stats?.ctimeMs ?? 0);
    return `${name}:${stats?.ino}:${stats?.size}:${stats?.mtimeMs}:${stats?.ctimeMs}`;
  });
  return { state: (await Promise.all(states)).join(), changed };
}

/** Next writes files that start with zz_next_route_ next to a route while it compiles it. */
const isGoSource = (name: string) => /\.go$/.test(name) && !/_test\.go$|^zz_next_route_/.test(name);

async function stateOfFile(file: string): Promise<string> {
  const stats = await stat(file).catch(() => undefined);
  return `${stats?.ino}:${stats?.size}:${stats?.mtimeMs}:${stats?.ctimeMs}`;
}

async function statesOfFiles(files: Iterable<string>): Promise<Map<string, string>> {
  return new Map(await Promise.all(Array.from(files, async (file) => [file, await stateOfFile(file)] as const)));
}

/** The folder of a file, or the nearest one above it that exists. */
function existingParent(file: string): string {
  let folder = dirname(file);
  while (!existsSync(folder) && folder !== dirname(folder)) folder = dirname(folder);
  return folder;
}

/** The folders with Go code that a route uses, starting with its own. */
async function dependencies(root: string, file: string, scan: ScanResult): Promise<string[]> {
  const folders = new Set([dirname(join(root, file)), ...scan.watch.map((folder) => resolve(root, folder))]);
  // The scanner does not know the folder of a package that does not exist yet.
  if (scan.diagnostics.some(({ severity }) => severity === "error")) {
    for (const folder of [...folders]) {
      const module = findModule(folder);
      if (!module) continue;
      const path = /^\s*module\s+"?([^\s"]+)/m.exec(await readFile(join(module, "go.mod"), "utf8"))?.[1];
      for (const name of (await readdir(folder).catch(() => [])).filter(isGoSource)) {
        const source = await readFile(join(folder, name), "utf8").catch(() => "");
        for (const [, text] of source.matchAll(/["`]([^"`\s]+)["`]/g)) {
          if (text!.startsWith(`${path}/`)) folders.add(join(module, text!.slice(path!.length + 1)));
        }
      }
    }
  }
  return [...folders];
}

function findModule(folder: string): string | undefined {
  for (; ; folder = dirname(folder)) {
    if (existsSync(join(folder, "go.mod"))) return folder;
    if (folder === dirname(folder)) return undefined;
  }
}

const isBelow = (folder: string, parent: string) => folder === parent || folder.startsWith(parent + sep);

const inodeOf = (folder: string) => statSync(folder, { throwIfNoEntry: false })?.ino;
