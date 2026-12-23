import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import type { BuildOptions } from "./build";

export type NextConfigFunction = (
  phase: string,
  context: { defaultConfig: NextConfig },
) => NextConfig | Promise<NextConfig>;

/** What next.config can export. */
export type NextConfigExport = NextConfig | Promise<NextConfig> | NextConfigFunction;

/**
 * Wraps the config in next.config, so that `next dev` and `next build` generate the types and the
 * client from the route files. If there are other wrappers, this must be the outermost one, because
 * it returns a function.
 */
export function withNextBridge(config: NextConfigExport = {}): NextConfigFunction {
  const root = findRoot();
  return (phase, context) => {
    const result = typeof config === "function" ? config(phase, context) : config;
    // Other phases, such as `next start`, use what the build generated. The code for these two is only
    // loaded here, so that a production server does not load it.
    if (phase === "phase-development-server") {
      return prepare(`dev:${root}`, root, result, async (options) => (await import("./watch")).startWatcher(options));
    }
    if (phase === "phase-production-build" || phase === "phase-analyze") {
      return prepare(`build:${root}`, root, result, async (options) => (await import("./build")).build(options));
    }
    return result;
  };
}

type Started = { promise: Promise<void>; done: boolean };

// On globalThis, because next.config may get another copy of this module.
const store = globalThis as { [key: symbol]: Map<string, Started> | undefined };
const started = (store[Symbol.for("next-bridge.config")] ??= new Map());

/** Runs `start` once per process, although Next loads its config more than once. */
function prepare(
  key: string,
  root: string,
  config: NextConfig | Promise<NextConfig>,
  start: (options: BuildOptions) => Promise<void>,
): NextConfig | Promise<NextConfig> {
  // Next also calls the function without waiting for the result, to check for a `webpack` config that
  // Turbopack would ignore. That happens after the first load, and only works without a promise.
  if (started.get(key)?.done) return config;
  return (async () => {
    const resolved = await config;
    // `next-go-bridge gen` generates by itself.
    const { isLoadedByGen } = await import("../cli/gen");
    if (isLoadedByGen()) return resolved;

    let state = started.get(key);
    if (!state) {
      const { basePath, trailingSlash, experimental, outputFileTracingRoot, turbopack, typescript } = resolved;
      // Next resolves these against the current folder, and prefers the first one.
      const turbopackRoot = outputFileTracingRoot ?? turbopack?.root;
      const promise = start({
        root,
        basePath,
        trailingSlash,
        tsconfigPath: typescript?.tsconfigPath,
        goRoutes: experimental?.goRoutes === true,
        turbopackRoot: turbopackRoot === undefined ? undefined : resolve(turbopackRoot),
      });
      started.set(key, (state = { promise, done: false }));
    }
    await state.promise;
    state.done = true;
    return resolved;
  })();
}

/**
 * The folder of the next.config that called `withNextBridge`. Next does not pass it on, and with
 * `next dev some/folder` it is not the current folder.
 */
function findRoot(): string {
  const { prepareStackTrace } = Error;
  try {
    Error.prepareStackTrace = (_, callSites) => callSites.map((site) => site.getFileName());
    const files = new Error().stack as unknown as (string | null | undefined)[];
    // Next compiles next.config.ts to next.config.compiled.js in the same folder.
    const file = files.find((name) => name && /[\\/]next\.config\.[^\\/]+$/.test(name));
    if (file) return dirname(file.startsWith("file:") ? fileURLToPath(file) : file);
  } finally {
    Error.prepareStackTrace = prepareStackTrace;
  }
  return process.cwd();
}
