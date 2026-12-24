import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { inspect } from "node:util";
import type { NextConfig, NextConfigComplete } from "next/dist/server/config-shared";
import { syncGoModule } from "../codegen/gomod";
import { generate } from "../codegen/index";
import type { Diagnostic, ScanResult } from "../codegen/ir";

/** Generates the code for the app in `root`. Returns false if the scanned code has errors. */
export async function gen(root: string): Promise<boolean> {
  return (await generateApp(root)) !== undefined;
}

/**
 * Does the work of `gen`. Returns next.config, or undefined if the scanned code has errors. With
 * `scans`, which it fills, the code is only a step for another command. Then it leaves out the notes about the client.
 */
export async function generateApp(root: string, scans?: Map<string, ScanResult>): Promise<NextConfigComplete | undefined> {
  checkFolder(root);
  const { config, turbopackRoot } = await loadNextConfig(root);
  const { basePath, trailingSlash, typescript } = config;
  // In CI, this may be the first command after an update of next-bridge.
  const { changed, warnings } = await syncGoModule({ root, turbopackRoot, download: false });
  for (const file of changed) console.log(`next-bridge: updated ${file}`);
  for (const warning of warnings) console.warn(warning);
  const { diagnostics } = await generate({ root, basePath, trailingSlash, tsconfigPath: typescript.tsconfigPath, scans });
  const shown = scans ? diagnostics.filter(({ severity }) => severity !== "info") : diagnostics;
  return printResult({ diagnostics: shown }) ? config : undefined;
}

/** Throws if `root` is not the folder of an app. */
export function checkFolder(root: string): void {
  if (!existsSync(join(root, "app")) && !existsSync(join(root, "src/app"))) {
    throw new Error(
      `next-bridge: ${root} has no app or src/app folder. Run this command in the folder with next.config.`,
    );
  }
}

/** Prints to stderr. Returns false if one of the diagnostics is an error. */
export function printDiagnostics(diagnostics: Diagnostic[]): boolean {
  for (const diagnostic of diagnostics) console.error(formatDiagnostic(diagnostic));
  return !diagnostics.some(({ severity }) => severity === "error");
}

/** Returns false if the scanned code has errors. */
export function printResult({ diagnostics }: { diagnostics: Diagnostic[] }): boolean {
  if (!printDiagnostics(diagnostics)) {
    console.error("next-bridge: .next-bridge/generated was not updated because of the errors above.");
    return false;
  }
  console.log("Generated .next-bridge/generated");
  return true;
}

/** "error: app/api/post/route.go:12: message", followed by the hint on its own indented lines. */
export function formatDiagnostic({ severity, file, line, message, hint }: Diagnostic): string {
  const text = `${severity}: ${file}:${line}: ${message}`;
  return hint ? `${text}\n${hint.replace(/^/gm, "  ")}` : text;
}

// On globalThis, because next.config may get another copy of this module.
const marker = Symbol.for("next-bridge.gen");

/**
 * True while `gen` loads next.config. `withNextBridge` must then return the config without
 * generating code or starting a watcher.
 */
export function isLoadedByGen(): boolean {
  return marker in globalThis;
}

export type LoadedConfig = {
  config: NextConfigComplete;
  /** Absolute, and only if next.config sets it. In `config`, Next fills it in. */
  turbopackRoot: string | undefined;
};

/** Loads next.config the way `next build` does, with the Next.js version of the app. */
export async function loadNextConfig(root: string): Promise<LoadedConfig> {
  const require = createRequire(join(root, "package.json"));
  let path: string;
  try {
    path = require.resolve("next/dist/server/config");
  } catch (cause) {
    throw new Error(`next-bridge: Next.js was not found from ${root}. Install the dependencies of the app first.`, {
      cause,
    });
  }

  // The `next` command sets it before it loads the config.
  (process.env as Record<string, string | undefined>).NODE_ENV ||= "production";
  Reflect.set(globalThis, marker, true);
  try {
    const { default: loadConfig, normalizeConfig } = require(path) as typeof import("next/dist/server/config");
    const phase = "phase-production-build";
    const config = await loadConfig(phase, root);
    // The module of next.config. How the export is wrapped depends on the format of the file.
    let exported: unknown = await loadConfig(phase, root, { rawConfig: true });
    while (typeof exported === "object" && exported && "default" in exported) exported = exported.default;
    const raw = config.configFile ? ((await normalizeConfig(phase, exported)) as NextConfig) : {};
    const turbopackRoot = raw.outputFileTracingRoot ?? raw.turbopack?.root;
    return { config, turbopackRoot: turbopackRoot === undefined ? undefined : resolve(turbopackRoot) };
  } catch (cause) {
    // The stack has the file and line in the config.
    throw new Error(`next-bridge: the Next.js config of ${root} could not be loaded.\n${inspect(cause)}`, { cause });
  } finally {
    Reflect.deleteProperty(globalThis, marker);
  }
}
