// Writes the docs of the npm package. Runs in `prepack`.
//
// - README.md, from the README of the repository
// - docs/, from docs/guide. AI agents read it there, so it always fits the installed version
//
// Links that leave these folders go to GitHub, because they would be wrong in the package.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";

const root = join(import.meta.dirname, "..");
const target = join(root, "packages/next-bridge");

/** The text for the package. `link` gets the path of each relative link, and returns the new one. */
function convert(file, link) {
  return readFileSync(join(root, file), "utf8")
    .replace(/^<!-- (source|fragment): .* -->\n/gm, "")
    .replace(/\]\((?![a-z]+:|#)([^)\s]+)\)/gi, (_, path) => `](${link(path)})`)
    .replace(/(\s(?:href|src|srcset)=")(?![a-z]+:|#)([^"\s]+)/gi, (_, start, path) => start + link(path));
}

const onGitHub = (path) =>
  /\.(webp|png|svg)$/.test(path)
    ? `https://raw.githubusercontent.com/nrmadi02/next-bridge/main/${path}`
    : `https://github.com/nrmadi02/next-bridge/blob/main/${path}`;

writeFileSync(join(target, "README.md"), convert("README.md", onGitHub));

rmSync(join(target, "docs"), { recursive: true, force: true });
mkdirSync(join(target, "docs"));
for (const page of readdirSync(join(root, "docs/guide"))) {
  const text = convert(`docs/guide/${page}`, (path) =>
    path.startsWith("../") ? onGitHub(posix.join("docs/guide", path)) : path,
  );
  writeFileSync(join(target, "docs", page), text);
}
