import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { inspect } from "node:util";
import { generate } from "../codegen/index";
import type { Diagnostic, NextOptions } from "../codegen/ir";

/** Generates the code for the app in `root`. Returns false if the scanned code has errors. */
export async function gen(root: string): Promise<boolean> {
  if (!existsSync(join(root, "app")) && !existsSync(join(root, "src/app"))) {
    throw new Error(
      `next-bridge: ${root} has no app or src/app folder. Run this command in the folder with next.config.`,
    );
  }
  const { diagnostics } = await generate({ root, ...(await loadNextOptions(root)) });
  for (const diagnostic of diagnostics) console.error(formatDiagnostic(diagnostic));
  if (diagnostics.some(({ severity }) => severity === "error")) {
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

/** Loads next.config the way `next build` does, with the Next.js version of the app. */
async function loadNextOptions(root: string): Promise<NextOptions> {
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
    const { default: loadConfig } = require(path) as typeof import("next/dist/server/config");
    const { basePath, trailingSlash } = await loadConfig("phase-production-build", root);
    return { basePath, trailingSlash };
  } catch (cause) {
    // The stack has the file and line in the config.
    throw new Error(`next-bridge: the Next.js config of ${root} could not be loaded.\n${inspect(cause)}`, { cause });
  } finally {
    Reflect.deleteProperty(globalThis, marker);
  }
}
