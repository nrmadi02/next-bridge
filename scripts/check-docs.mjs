// Checks README.md, CONTRIBUTING.md, docs/guide, and the skill for AI agents:
//
//   pnpm check:docs [--write]
//
// - Every ts, tsx, js, jsx, and go block is a copy of a file in examples/docs, whose test compiles and
//   runs it. The line above the block names the file, and optionally a `#region` in it:
//
//     <!-- source: shared/examples/calls.ts#input -->
//
//   So is every dockerfile, nginx, and caddyfile block, and every other block with such a line. Their files are in
//   examples/docs/docker, and `pnpm test:docker` uses them. All of them must be on a page. For Alpine
//   Linux, that test applies alpine.diff to the Dockerfile, so this script checks that it can.
//   A block that is only a fragment says why: <!-- fragment: reason -->. `--write` updates the copies.
// - Every relative link and image points to a file in Git, and every anchor to a heading.
// - The skill names pages of the guide without a link, because they are in node_modules for its reader.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { docker, DOCKERFILES, withTarball } from "./docker/dockerfile.mjs";

const root = join(import.meta.dirname, "..");
const examples = join(root, "examples/docs");
const write = process.argv.includes("--write");

const SKILL = "packages/next-bridge/skills/next-go-bridge/SKILL.md";
const files = [
  join(root, "README.md"),
  join(root, "CONTRIBUTING.md"),
  ...readdirSync(join(root, "docs/guide")).filter((name) => name.endsWith(".md")).sort().map((name) => join(root, "docs/guide", name)),
  join(root, SKILL),
];
const problems = [];
const fragments = [];
const used = new Set();
let copies = 0;

/** The text of a file or of a region in it, without the region markers and what they leave behind. */
function readSource(reference) {
  const [path, region] = reference.split("#");
  // The tests only use these folders.
  if (!/^(shared|go|ts|docker)\//.test(path)) throw new Error(`${path} is not in shared/, go/, ts/, or docker/ of examples/docs`);
  const file = join(examples, path);
  if (!existsSync(file)) throw new Error(`examples/docs/${path} does not exist`);
  used.add(file);

  const lines = [];
  let current;
  let found = false;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const start = /^\s*\/\/ #region (\S+)$/.exec(line);
    if (start) {
      if (current) throw new Error(`examples/docs/${path}: #region ${start[1]} is inside #region ${current}`);
      current = start[1];
      found ||= current === region;
    } else if (/^\s*\/\/ #endregion$/.test(line)) {
      current = undefined;
    } else if (!region || current === region) {
      lines.push(line);
    }
  }
  if (current) throw new Error(`examples/docs/${path}: #region ${current} has no end`);
  if (region && !found) throw new Error(`examples/docs/${path} has no #region ${region}`);

  const indents = lines.filter((line) => line.trim()).map((line) => /^\s*/.exec(line)[0].length);
  const indent = Math.min(...indents);
  return lines.map((line) => line.slice(indent)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function checkBlocks(file, text) {
  const lines = text.split("\n");
  const result = [];
  for (let i = 0; i < lines.length; i++) {
    result.push(lines[i]);
    const fence = /^(\s*)(`{3,}|~{3,})\s*(\w*)/.exec(lines[i]);
    if (!fence) continue;

    const start = i;
    const closing = lines.findIndex((line, index) => index > start && line.trim() === fence[2]);
    const at = `${relative(root, file)}:${start + 1}`;
    if (closing < 0) {
      problems.push(`${at}: the code block has no end`);
      return text;
    }
    let content = lines.slice(start + 1, closing);
    i = closing;
    const marker = /^\s*<!-- (source|fragment): (.+?) -->$/.exec(lines[start - 1] ?? "");
    if (marker || /^(ts|tsx|typescript|js|jsx|mjs|javascript|go|golang|dockerfile|nginx|caddyfile)$/i.test(fence[3])) {
      if (!marker) {
        problems.push(`${at}: the line above the code block needs <!-- source: file#region --> or <!-- fragment: reason -->`);
      } else if (marker[1] === "fragment") {
        fragments.push(`${at}: ${marker[2]}`);
      } else {
        copies++;
        try {
          const expected = readSource(marker[2]).split("\n").map((line) => (line ? fence[1] + line : line));
          if (expected.join("\n") !== content.join("\n")) {
            if (write) content = expected;
            else problems.push(`${at}: the code block differs from examples/docs/${marker[2]}. Run "pnpm check:docs --write"`);
          }
        } catch (error) {
          problems.push(`${at}: ${error.message}`);
        }
      }
    }
    result.push(...content, lines[closing]);
  }
  return result.join("\n");
}

const withoutCode = (text) => text.replace(/^\s*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\s*\1\s*$/gm, "");

/** The anchors that GitHub gives to the headings. */
function anchorsOf(file) {
  const seen = new Map();
  return [...withoutCode(readFileSync(file, "utf8")).matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) => {
    const slug = heading
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}_ -]/gu, "")
      .replaceAll(" ", "-");
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    return count ? `${slug}-${count}` : slug;
  });
}

function checkLinks(file, text) {
  const plain = withoutCode(text).replace(/`[^`\n]*`/g, "");
  for (const [, markdown, html] of plain.matchAll(/\]\(([^)\s]+)\)|\s(?:href|src|srcset)="([^"\s]+)"/g)) {
    const link = markdown ?? html;
    if (/^[a-z]+:/i.test(link)) continue;
    const [path, anchor] = link.split("#");
    const target = path ? resolve(dirname(file), path) : file;
    const problem = (message) => problems.push(`${relative(root, file)}: the link ${link} ${message}`);
    if (!existsSync(target)) problem("points to a file that does not exist");
    else if (spawnSync("git", ["check-ignore", "-q", target], { cwd: root }).status === 0) problem("points to a file that Git ignores");
    else if (anchor && !anchorsOf(target).includes(anchor)) problem("points to a heading that does not exist");
  }
}

for (const file of files) {
  const before = readFileSync(file, "utf8");
  const text = checkBlocks(file, before);
  if (text !== before) {
    writeFileSync(file, text);
    console.log(`Updated ${relative(root, file)}`);
  }
  checkLinks(file, text);
}

for (const name of readdirSync(docker)) {
  if (!used.has(join(docker, name))) problems.push(`examples/docs/docker/${name}: no page shows this file`);
}
for (const [system, dockerfile] of Object.entries(DOCKERFILES)) {
  try {
    withTarball(dockerfile(), "package.tgz");
  } catch (error) {
    problems.push(`The Dockerfile for ${system} cannot be made: ${error.message}`);
  }
}

for (const [, page] of readFileSync(join(root, SKILL), "utf8").matchAll(/`([\w-]+\.md)`/g)) {
  if (!existsSync(join(root, "docs/guide", page))) problems.push(`${SKILL}: docs/guide/${page} does not exist`);
}

for (const problem of problems) console.error(problem);
console.log(`${files.length} files, ${copies} code blocks from examples/docs, ${fragments.length} fragments`);
for (const fragment of fragments) console.log(`  fragment: ${fragment}`);
process.exit(problems.length > 0 ? 1 : 0);
