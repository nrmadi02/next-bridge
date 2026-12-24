import { existsSync } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { generate, prepareScanner } from "../codegen/index";
import { setUpGoModule } from "../codegen/gomod";
import { initCommand, notInstalled } from "../codegen/package-manager";
import { append, applyEdits, eolOf, findProperty, parseJsonc } from "./edit";
import { isIgnored, launcherFile, read, setUpEditor } from "./editor";
import { loadNextConfig, printResult } from "./gen";
import { editNextConfig } from "./next-config";

/** In the order in which Next looks for them. */
const configNames = ["next.config.js", "next.config.mjs", "next.config.ts", "next.config.mts"];

const findConfig = (folder: string) => configNames.find((name) => existsSync(join(folder, name)));

/**
 * Sets up next-bridge in the app in `root`. It can run again at any time, and then only adds what is
 * missing. Returns false if something failed that the user has to fix first.
 */
export async function init(root: string): Promise<boolean> {
  root = resolve(root);
  const source = existsSync(join(root, "app")) ? "" : existsSync(join(root, "src/app")) ? "src/" : undefined;
  if (source === undefined) {
    throw new Error(
      `next-bridge: ${root} has no app or src/app folder. Run this command in the folder with next.config.`,
    );
  }
  const parents = foldersAbove(root);
  const folders = [root, ...allAbove(root)];
  if (!folders.some((folder) => existsSync(join(folder, "node_modules/next-go-bridge/package.json")))) {
    // npx can run a copy that is not installed, but next.config and lib import it.
    throw notInstalled(root, folders);
  }
  const [configFolder] = folders.filter(findConfig);
  if (configFolder && configFolder !== root) {
    throw new Error(
      `next-bridge: ${root} has no next.config, so Next uses the one in ${configFolder}. Create one for this app, then try again.`,
    );
  }
  // Before any change, because it fails if next.config has an error.
  const { config, turbopackRoot } = await loadNextConfig(root);

  const changed: string[] = [];
  const notes: string[] = [];
  const problems: string[] = [];
  const attempt = async <T>(action: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await action();
    } catch (error) {
      const { message } = error as Error;
      // After an expected error, the other parts can still be set up.
      if (!message.startsWith("next-bridge: ")) throw error;
      problems.push(message);
      return undefined;
    }
  };

  const go = await attempt(async () => {
    const started = Date.now();
    const result = await setUpGoModule({ root, turbopackRoot });
    if (!result) {
      notes.push(
        "Go is not installed, so go.mod, experimental.goRoutes, and the editor support for Go were skipped. " +
          `To write routes in Go, install it from https://go.dev/dl and run "${initCommand()}" again.`,
      );
      return undefined;
    }
    changed.push(...result.changed);
    for (const file of result.changed) {
      const sums = join(dirname(file), "go.sum");
      if ((await stat(sums).catch(() => undefined))?.mtimeMs! >= started) changed.push(sums);
    }
    notes.push(...result.warnings.map((warning) => warning.replace(/^next-bridge: /, "")));
    return result;
  });

  await setUpNextConfig(root, go !== undefined && config.experimental.goRoutes !== true, changed, notes);
  await setUpTsconfig(resolve(root, config.typescript.tsconfigPath ?? "tsconfig.json"), changed, notes);

  const patterns = [".next-bridge/", "/.next-bridge/", ".next-bridge", "/.next-bridge"];
  const ignored = [root, ...parents].map(async (folder) =>
    (await linesOf(join(folder, ".gitignore"))).some((line) => patterns.includes(line) && (folder === root || !line.startsWith("/"))),
  );
  if (!(await Promise.all(ignored)).includes(true)) {
    await addIgnored(root, ["# next-bridge", ".next-bridge/"], changed);
  }

  const up = source ? "../../" : "../";
  for (const [name, factory, module] of [
    ["client", "createClient", "next-go-bridge/client"],
    ["server", "createServerClient", "next-go-bridge/client/server"],
  ] as const) {
    const path = `${source}lib/api.${name}`;
    const generated = `${up}.next-bridge/generated/manifest`;
    const content =
      name === "client"
        ? `import { ${factory} } from "${module}";
import { manifest } from "${generated}.client";
import { validators } from "${generated}.validators";

export const api = ${factory}(manifest, { validators });
`
        : `import { ${factory} } from "${module}";
// import { direct } from "${generated}.direct";
import { manifest } from "${generated}.server";

export const api = ${factory}(manifest, {
  // Calls route.ts files without HTTP. To turn it on, uncomment \`direct\` and its import.
  // Warning: these calls skip proxy.ts, and the redirects, rewrites, and headers of next.config.
  // Every handler must then check by itself who may call it.
  // direct,
});
`;
    const existing = ["ts", "tsx", "js", "jsx", "mjs"].map((extension) => `${path}.${extension}`).find((file) => existsSync(join(root, file)));
    if (existing) {
      if (!(await read(join(root, existing)))!.includes(module)) {
        notes.push(`${existing} already exists and does something else, so it was not changed. Add this to another file:\n\n${content.trimEnd().replace(/^(?=.)/gm, "  ")}`);
      }
      continue;
    }
    const file = join(root, `${path}.ts`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
    changed.push(file);
  }

  let editorChanged = false;
  if (go) {
    const editor = await setUpEditor(root, parents);
    if (editor.launcherIgnored) await includeLauncher(root, changed, notes);
    editorChanged = editor.changed.length > 0;
    changed.push(...editor.changed);
    notes.push(...editor.notes);
    // Not needed for the first route, but then the editor would only work after `next dev`.
    await attempt(() => prepareScanner(root));
  }

  // So that the imports in lib exist.
  const { basePath, trailingSlash, typescript } = config;
  const generated = await attempt(async () => printResult(await generate({ root, basePath, trailingSlash, tsconfigPath: typescript.tsconfigPath })));

  const files = [...new Set(changed)].map((file) => `  ${relative(root, file)}`).sort();
  const complete = notes.length + problems.length === 0;
  console.log(
    files.length > 0
      ? `\nChanged:\n${files.join("\n")}`
      : `\n${complete ? "Everything was already set up. " : ""}No files were changed.`,
  );
  for (const note of new Set(notes)) console.log(`\nNote: ${note}`);
  for (const problem of new Set(problems)) console.error(`\n${problem}`);
  if (problems.length > 0) {
    console.error(`\nnext-bridge: the setup is not complete. Fix the problem above, then run "${initCommand()}" again.`);
    return false;
  }
  if (!generated) return false;
  if (files.length > 0) {
    const api = `${source}app/api/hello/route`;
    const restart = editorChanged ? "\n  4. Restart the Go language server if your editor is open." : "";
    console.log(`
Next steps:
  1. Commit these files.
  2. Add a route${go ? `, such as ${api}.go or ${api}.ts` : `, such as ${api}.ts`}, and start "next dev".
  3. Call it with "api" from ${source}lib/api.server in Server Components, or from ${source}lib/api.client in Client Components.${restart}
  ${restart ? 5 : 4}. If you use an AI agent, run "npx skills add nrmadi02/next-bridge" to teach it next-bridge.`);
  }
  return true;
}

const allAbove = (folder: string): string[] =>
  dirname(folder) === folder ? [] : [dirname(folder), ...allAbove(dirname(folder))];

/** The folders above the app in the same Git repository, up to its root. None if there is no repository. */
function foldersAbove(root: string): string[] {
  const folders = [root, ...allAbove(root)];
  const index = folders.findIndex((folder) => existsSync(join(folder, ".git")));
  // Some people have their home folder in Git.
  return index === -1 || folders[index] === homedir() ? [] : folders.slice(1, index + 1);
}

async function setUpNextConfig(root: string, goRoutes: boolean, changed: string[], notes: string[]): Promise<void> {
  const name = findConfig(root);
  if (!name) {
    const typescript = existsSync(join(root, "tsconfig.json"));
    const file = join(root, typescript ? "next.config.ts" : "next.config.mjs");
    const type = typescript ? 'import type { NextConfig } from "next";\n' : "";
    const annotation = typescript ? "const nextConfig: NextConfig" : '/** @type {import("next").NextConfig} */\nconst nextConfig';
    const text = `${type}\n${annotation} = {\n};\n\nexport default nextConfig;\n`.trimStart();
    await writeFile(file, editNextConfig(text, { typescript, goRoutes })!);
    changed.push(file);
    return;
  }

  const file = join(root, name);
  const source = (await read(file))!;
  const result = editNextConfig(source, { typescript: /\.m?ts$/.test(name), goRoutes });
  if (result === undefined) {
    const isWrapped = source.includes("next-go-bridge/config");
    notes.push(
      [
        `${name} was not changed, because it does not simply export an object. Make this change yourself:`,
        ...(isWrapped
          ? []
          : [
              "",
              "  // At the top, or with require() in a CommonJS file:",
              '  import { withNextBridge } from "next-go-bridge/config";',
              "",
              "  // Around what the file exports now. It must be the outermost wrapper:",
              "  export default withNextBridge(/* what the file exports now */);",
            ]),
        ...(goRoutes ? ["", "  // In the config object, for routes in Go:", "  experimental: { goRoutes: true },"] : []),
      ].join("\n"),
    );
  } else if (result !== source) {
    await writeFile(file, result);
    changed.push(file);
  }
}

const generatedFolder = ".next-bridge/generated";

/** TypeScript skips folders that start with a dot, unless `include` names them. */
async function setUpTsconfig(file: string, changed: string[], notes: string[]): Promise<void> {
  const source = await read(file);
  if (source === undefined) return; // The app only uses JavaScript.
  const manual = () => notes.push(`${file} was not changed. Add "${generatedFolder}" to its "include".`);
  const tsconfig = parseJsonc(source);
  if (!tsconfig) return void manual();

  const include = findProperty(tsconfig, "include");
  let edits;
  if (!include) {
    // It may inherit `include`, and an own one would replace that.
    if (findProperty(tsconfig, "extends")) return void manual();
    // The default is everything, unless there are `files`.
    const all = findProperty(tsconfig, "files") ? "" : `"**/*", `;
    edits = append(source, tsconfig, `"include": [${all}"${generatedFolder}"]`, false);
  } else {
    const list = include.type === "ObjectProperty" ? include.value : undefined;
    if (list?.type !== "ArrayExpression") return void manual();
    if (list.elements.some((element) => element?.type === "StringLiteral" && element.value.includes(".next-bridge"))) return;
    edits = append(source, list, `"${generatedFolder}"`, false);
  }
  await writeFile(file, applyEdits(source, edits));
  changed.push(file);
}

/** The settings are committed, so the launcher has to be too. */
async function includeLauncher(root: string, changed: string[], notes: string[]): Promise<void> {
  const file = join(root, ".gitignore");
  const before = await read(file);
  await addIgnored(root, [`!/${launcherFile}`], []);
  if (!(await isIgnored(root, launcherFile))) {
    changed.push(file);
    return;
  }
  // Git does not look into an ignored folder, so an exception for a file in it has no effect.
  if (before === undefined) await rm(file);
  else await writeFile(file, before);
  notes.push(
    `Git ignores ${launcherFile}, but not the editor settings that need it. Without it, the Go language server ` +
      `does not work for your team. Add it with:\n  git add -f ${launcherFile}`,
  );
}

const linesOf = async (file: string): Promise<string[]> => ((await read(file)) ?? "").split(/\r?\n/).map((line) => line.trim());

async function addIgnored(root: string, lines: string[], changed: string[]): Promise<void> {
  const file = join(root, ".gitignore");
  const source = (await read(file)) ?? "";
  const eol = eolOf(source);
  const separator = !source ? "" : (source.endsWith("\n") ? "" : eol) + (lines[0]!.startsWith("#") ? eol : "");
  await writeFile(file, `${source}${separator}${lines.join(eol)}${eol}`);
  changed.push(file);
}
