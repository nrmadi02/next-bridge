import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ScanResult } from "../../src/codegen/ir";

export const packageRoot = join(import.meta.dirname, "../..");
const fixtures = join(packageRoot, "test/fixtures");

/** Reads the scan of a fixture in test/fixtures/ir. */
export async function loadScan(name: string): Promise<ScanResult> {
  return JSON.parse(await readFile(join(fixtures, `ir/${name}.json`), "utf8")).scan;
}

const folders: string[] = [];

/** An empty folder outside the repo. */
export async function temporaryFolder(): Promise<string> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "next-bridge-test-")));
  folders.push(folder);
  return folder;
}

export async function removeTemporaryFolders(): Promise<void> {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
}

/** A copy of test/fixtures/app, where `next-go-bridge` resolves to the source in src/. */
export async function copyApp(): Promise<string> {
  const folder = await temporaryFolder();
  const root = join(folder, "app");
  await Promise.all([
    cp(join(fixtures, "app"), root, { recursive: true }),
    cp(join(fixtures, "ir/go-sdk"), join(folder, "go-sdk"), { recursive: true }),
    symlink(join(packageRoot, "node_modules"), join(folder, "node_modules")),
  ]);
  await writeTsconfig(root);
  return root;
}

export async function writeTsconfig(root: string, options: Record<string, unknown> = {}): Promise<void> {
  const compilerOptions = {
    target: "es2022",
    lib: ["es2023", "dom", "dom.iterable", "dom.asynciterable"],
    module: "esnext",
    moduleResolution: "bundler",
    types: ["node"],
    strict: true,
    noUnusedLocals: true,
    verbatimModuleSyntax: true,
    isolatedModules: true,
    skipLibCheck: true,
    noEmit: true,
    paths: {
      "@/*": ["./*"],
      "next-go-bridge/client/server": [join(packageRoot, "src/client/server.ts")],
      "next-go-bridge/*": [join(packageRoot, "src/*/index.ts")],
    },
    ...options,
  };
  const include = ["app", "lib", ".next-bridge/generated"];
  await writeFile(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions, include }));
}

/** Runs the real `tsc` and returns its errors, one string for each. */
export async function tsc(root: string): Promise<string[]> {
  const bin = join(packageRoot, "node_modules/typescript/bin/tsc");
  try {
    await promisify(execFile)(process.execPath, [bin, "-p", root, "--pretty", "false"], { cwd: root });
    return [];
  } catch (error) {
    const { stdout } = error as { stdout?: string };
    if (!stdout) throw error;
    return stdout.trim().split(/\n(?! )/);
  }
}

/** Replaces text in a file of a copied app. */
export async function edit(root: string, file: string, from: string, to: string): Promise<void> {
  const text = await readFile(join(root, file), "utf8");
  if (!text.includes(from)) throw new Error(`${file} does not contain ${from}`);
  await writeFile(join(root, file), text.replaceAll(from, to));
}

/** All generated files in one text, for a golden file that the type checker of this repo ignores. */
export const goldenText = (files: Record<string, string>) =>
  Object.entries(files)
    .map(([name, content]) => `=== ${name}\n${content}`)
    .join("\n");
