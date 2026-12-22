// Writes packages/next-bridge/README.md for npm, from the README of the repository. Runs in `prepack`.
//
// npm resolves relative links from the folder of the package, where they would be wrong.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const text = readFileSync(join(root, "README.md"), "utf8")
  .replace(/^<!-- source: .* -->\n/gm, "")
  .replace(/\]\((?![a-z]+:|#)([^)\s]+)\)/gi, "](https://github.com/nrmadi02/next-bridge/blob/main/$1)");
writeFileSync(join(root, "packages/next-bridge/README.md"), text);
