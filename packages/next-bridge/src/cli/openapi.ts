import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { writeIfChanged } from "../codegen/files";
import type { ScanResult } from "../codegen/ir";
import { generator } from "../codegen/openapi/document";
import { describeApp } from "../codegen/openapi/index";
import { checkFolder, generateApp, printDiagnostics } from "./gen";

/**
 * Generates the code, and then writes the OpenAPI document to `file`. Nothing depends on stdout, because
 * next.config can print something too. Returns false if the routes have errors.
 */
export async function openapi(root: string, file = "openapi.json"): Promise<boolean> {
  checkFolder(root);
  // next.config could change the current folder.
  const path = resolve(root, file);
  await checkTarget(path, file);

  const scans = new Map<string, ScanResult>();
  const config = await generateApp(root, scans);
  const result = config && (await describe(root, scans, config));
  if (!result?.document) {
    console.error(`next-bridge: ${file} was not written because of the errors above.`);
    return false;
  }

  await checkTarget(path, file);
  try {
    await mkdir(dirname(path), { recursive: true });
    // Renaming a file to a symbolic link would replace the link.
    await writeIfChanged(existsSync(path) ? await realpath(path) : path, `${JSON.stringify(result.document, null, 2)}\n`);
  } catch (cause) {
    throw new Error(`next-bridge: ${file} could not be written. ${(cause as Error).message}`, { cause });
  }
  for (const warning of result.warnings) console.error(`info: ${warning}`);
  console.log(`Generated ${file}`);
  return true;
}

type Config = NonNullable<Awaited<ReturnType<typeof generateApp>>>;

async function describe(root: string, scans: Map<string, ScanResult>, { basePath, trailingSlash, typescript }: Config) {
  const options = { basePath, trailingSlash, tsconfigPath: typescript.tsconfigPath };
  const result = await describeApp({ root, scans: scans.values(), ...options });
  printDiagnostics(result.diagnostics);
  return result;
}

/** Throws if `path` is something that this command did not write. */
async function checkTarget(path: string, file: string): Promise<void> {
  // A part of the path can also be a file, which mkdir reports.
  const target = await stat(path).catch(() => undefined);
  if (!target) return;
  if (!target.isFile()) throw new Error(`next-bridge: ${file} is not a file. Choose another one: next-go-bridge openapi <file>`);
  if (isGenerated(await readFile(path, "utf8"))) return;
  throw new Error(
    `next-bridge: ${file} was not written by this command, so it is not overwritten. Delete it, or choose another ` +
      `file: next-go-bridge openapi <file>`,
  );
}

function isGenerated(text: string): boolean {
  try {
    return (JSON.parse(text) as Record<string, unknown> | null)?.["x-generated-by"] === generator;
  } catch {
    return false;
  }
}
