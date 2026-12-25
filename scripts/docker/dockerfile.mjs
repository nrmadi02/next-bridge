// The Dockerfile of docs/guide/deployment.md, and the change for Alpine Linux that the page shows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const docker = join(import.meta.dirname, "../../examples/docs/docker");
const read = (name) => readFileSync(join(docker, name), "utf8");

/** Replaces lines that are in the text exactly once. */
function replaceLines(text, before, after) {
  const parts = `\n${text}`.split(`\n${before}\n`);
  assert.equal(parts.length, 2, `the file must have these lines exactly once:\n${before}`);
  return parts.join(`\n${after}\n`).slice(1);
}

/** Each part of alpine.diff, between empty lines, has the old lines with "-" and then the new ones with "+". */
function forAlpine(text) {
  for (const part of read("alpine.diff").trim().split(/\n\n+/)) {
    const lines = part.split("\n");
    const of = (sign) => lines.filter((line) => line.startsWith(sign)).map((line) => line.slice(1)).join("\n");
    assert.deepEqual([...lines].sort((a, b) => (a[0] === b[0] ? 0 : a[0] === "-" ? -1 : 1)), lines, "alpine.diff: the old lines come first");
    assert.ok(of("-") && of("+") && lines.every((line) => /^[-+]/.test(line)), `alpine.diff: a part needs old and new lines, and nothing else:\n${part}`);
    text = replaceLines(text, of("-"), of("+"));
  }
  assert.ok(!text.includes("bookworm"), "alpine.diff leaves a Debian image in the Dockerfile");
  return text;
}

/** The files of the docs for one system. */
export const DOCKERFILES = {
  debian: () => read("Dockerfile"),
  alpine: () => forAlpine(read("Dockerfile")),
};

/** The version of next-bridge in the test is not on npm, so its tarball has to be in the image. */
export function withTarball(dockerfile, tarball) {
  const line = "COPY package.json package-lock.json ./";
  return replaceLines(dockerfile, line, `${line}\nCOPY ${tarball} ./`);
}

/** The certificate for "localhost" comes from Caddy itself. For another name, Caddy would ask a public CA. */
export const caddyfile = () => replaceLines(read("Caddyfile"), "example.com {", "localhost {");
