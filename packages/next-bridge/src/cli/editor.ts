import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { append, applyEdits, eolOf, findProperty, parseJsonc, stepOf } from "./edit";

const variable = "GOPACKAGESDRIVER";
const settingsFile = ".vscode/settings.json";
export const launcherFile = ".vscode/next-bridge-driver";

/**
 * Is committed, so it must work before anything is compiled. If the file did not exist, gopls would
 * stop working for all Go files.
 */
const launcher = `#!/bin/sh
# Added by "next-go-bridge init", and set in the "go.toolsEnvVars" setting. Commit this file.
# It makes the Go language server understand route folders such as [id]. The program for it is part of
# the Go scanner, which "next dev" compiles. Without it, the language server works as usual.
app=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
for driver in "$app"/.next-bridge/cache/go-scanner-*; do
  # It may be from another system or an older version.
  if "$driver" driver </dev/null >/dev/null 2>&1; then exec "$driver" driver "$app" "$@"; fi
done
echo '{"NotHandled":true}'
`;

export type EditorResult = {
  /** Absolute paths of the files that were created or changed. */
  changed: string[];
  /** What the user has to know or do. */
  notes: string[];
  /** Whether Git ignores the launcher, but not all settings that need it. */
  launcherIgnored: boolean;
};

/** Makes gopls use the packages driver in go-scanner/driver.go. `parents` are the folders above the app in the same repo. */
export async function setUpEditor(root: string, parents: string[]): Promise<EditorResult> {
  const result: EditorResult = { changed: [], notes: [], launcherIgnored: false };
  if (process.platform === "win32") {
    result.notes.push("The Go editor support for route folders such as [id] does not work on Windows yet, so it was skipped.");
    return result;
  }
  const current = process.env[variable];
  if (current !== undefined && !current.endsWith(`/${launcherFile}`)) {
    result.notes.push(
      `${variable} is set in your environment, so it was not changed. Without the one from next-bridge, ` +
        "the Go language server shows false errors in route folders such as [id].",
    );
    return result;
  }

  // The launcher first, because the settings must never point to a missing file.
  const file = join(root, launcherFile);
  const isCurrent = (await read(file)) === launcher && ((await stat(file)).mode & 0o111) === 0o111;
  if (!isCurrent) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, launcher);
    await chmod(file, 0o755);
    result.changed.push(file);
  }

  // An editor only reads the settings in the folder that it opens. Files outside the app are not
  // created, but if a parent has settings, it is probably opened too.
  const withSettings = parents.filter((folder) => existsSync(join(folder, settingsFile)));
  for (const folder of [root, ...withSettings]) await addSetting(folder, root, result);
  if (parents.length > 0 && withSettings.length === 0) {
    const top = parents.at(-1)!;
    result.notes.push(
      `If you open ${top} in the editor instead of the app, add this to ${join(top, settingsFile)}:\n` +
        `  "go.toolsEnvVars": { "${variable}": "${driverPath(top, root)}" }`,
    );
  }
  const settings = [root, ...withSettings].map((folder) => isIgnored(folder, settingsFile));
  result.launcherIgnored = (await isIgnored(root, launcherFile)) && (await Promise.all(settings)).includes(false);
  return result;
}

/** The Go extension replaces ${workspaceFolder} in the values of go.toolsEnvVars. */
const driverPath = (folder: string, root: string): string =>
  ["${workspaceFolder}", ...relative(folder, root).split(sep).filter(Boolean), launcherFile].join("/");

async function addSetting(folder: string, root: string, { changed, notes }: EditorResult): Promise<void> {
  const file = join(folder, settingsFile);
  const value = driverPath(folder, root);
  const source = (await read(file)) ?? "";
  // An empty file is common, and the editor accepts it.
  const text = source.trim() ? source : "{}\n";
  const settings = parseJsonc(text);
  const name = "go.toolsEnvVars";
  const variables = settings && findProperty(settings, name);
  const object = variables?.type === "ObjectProperty" && variables.value.type === "ObjectExpression" ? variables.value : undefined;
  if (!settings || (variables && !object)) {
    notes.push(`${file} could not be read, so it was not changed. Add this to it:\n  "${name}": { "${variable}": "${value}" }`);
    return;
  }

  const existing = object && findProperty(object, variable);
  if (existing) {
    if (existing.type !== "ObjectProperty" || existing.value.type !== "StringLiteral" || existing.value.value !== value) {
      notes.push(
        `${file} already sets ${variable}, so it was not changed. An editor window can only use one. For the one ` +
          `from next-bridge, which prevents false errors in route folders such as [id], set it to "${value}".`,
      );
    }
    return;
  }

  const entry = `"${variable}": ${JSON.stringify(value)}`;
  const edits = object
    ? append(text, object, entry, false)
    : append(text, settings, (indent) => [`"${name}": {`, `${indent}${stepOf(text)}${entry}`, `${indent}}`].join(eolOf(text)), false);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, applyEdits(text, edits));
  changed.push(file);
}

/** False for a file that is already in Git. */
export async function isIgnored(root: string, file: string): Promise<boolean> {
  try {
    await promisify(execFile)("git", ["check-ignore", "-q", file], { cwd: root });
    return true;
  } catch {
    return false; // or there is no Git
  }
}

export async function read(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
