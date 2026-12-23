import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import { generate } from "../../../../packages/next-bridge/dist/codegen/index.js";

const demo = join(import.meta.dirname, "../..");
const skipped = ["node_modules", ".next", ".next-bridge", ".data", "test-results", "tsconfig.tsbuildinfo"];
/** Each check generates the types and runs `tsc`, while CI runs the browser tests on the same machine. */
const TIMEOUT = 180_000;
let root: string;

/** A copy of the demo, so the files of the demo itself never change. */
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "next-bridge-demo-")));
  await cp(demo, root, { recursive: true, filter: (source) => source === demo || !skipped.includes(basename(source)) });
  await symlink(join(demo, "node_modules"), join(root, "node_modules"));
  await edit("go.mod", "../../packages", join(demo, "../../packages"));
  // This file imports from outside the demo with a relative path.
  await rm(join(root, "tests/types/rename.test.ts"));
});
afterAll(() => rm(root, { recursive: true, force: true }));

test("the demo has no type errors", async () => {
  expect(await check()).toEqual([]);
}, TIMEOUT);

// Each test ends without type errors, so the next one does not have to check that again.
test.each([
  { what: "a response field", file: "internal/posts/posts.go", from: '`json:"title"`', to: '`json:"headline"`', field: "title" },
  { what: "a request field", file: "app/api/go/posts/[id]/route.go", from: '`json:"version"`', to: '`json:"revision"`', field: "version" },
  { what: "a field of an error", file: "internal/posts/posts.go", from: '`json:"current"`', to: '`json:"latest"`', field: "current" },
  { what: "a field of a chunk", file: "app/api/go/chat/route.go", from: '`json:"text"`', to: '`json:"token"`', field: "text" },
  { what: "a form field", file: "app/api/go/lab/upload/route.go", from: '`form:"photos,omitempty"`', to: '`form:"pictures,omitempty"`', field: "photos" },
])("renaming $what in a Go struct is an error at the caller", async ({ file, from, to, field }) => {
  await edit(file, from, to);
  const errors = await check();
  console.log(errors.filter((error) => error.startsWith("lib/calls.ts")).join("\n"));
  expect(errors.filter((error) => error.startsWith("lib/calls.ts") && error.includes(`'${field}'`))).not.toEqual([]);

  await edit(file, to, from);
  expect(await check()).toEqual([]);
}, TIMEOUT);

/** Generates the types and returns the errors of `tsc`. */
async function check(): Promise<string[]> {
  const { diagnostics } = await generate({ root });
  // Schemas that are written in a route file give an info.
  expect(diagnostics.filter(({ severity }) => severity !== "info")).toEqual([]);
  try {
    await promisify(execFile)(join(demo, "node_modules/.bin/tsc"), ["-p", root, "--pretty", "false"], { cwd: root });
    return [];
  } catch (error) {
    const { stdout } = error as { stdout?: string };
    if (!stdout) throw error;
    return stdout.trim().split(/\n(?! )/);
  }
}

async function edit(file: string, from: string, to: string): Promise<void> {
  const path = join(root, file);
  const text = await readFile(path, "utf8");
  expect(text).toContain(from);
  await writeFile(path, text.replace(from, to));
}
