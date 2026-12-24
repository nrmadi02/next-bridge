// Writes the OpenAPI document of the demo with every supported version of TypeScript, and compares it with the one in
// the tests of the package:
//
//   node scripts/openapi/compilers.mjs
//
// TYPESCRIPT_7 can be the folder of a TypeScript 7, if the alias `typescript-7` is not installed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const VERSIONS = ["5.9", "6.0", "7.1"];

const repo = join(import.meta.dirname, "../..");
const demo = join(repo, "examples/demo");
const bridge = join(repo, "packages/next-bridge");
const golden = readFileSync(join(bridge, "test/codegen/openapi/golden/demo.json"), "utf8");

const installed = (name) => join(bridge, "node_modules", name);
const compilers = [installed("typescript"), installed("typescript-6"), [installed("typescript-7"), process.env.TYPESCRIPT_7].find((folder) => folder && existsSync(folder))]
  .filter((folder) => folder && existsSync(folder))
  .map((folder) => ({ folder: realpathSync(folder), version: JSON.parse(readFileSync(join(folder, "package.json"), "utf8")).version }));
assert.deepEqual(compilers.map(({ version }) => version.split(".").slice(0, 2).join(".")), VERSIONS, "The versions of TypeScript to test");

/** Inside the repo, because Next.js only compiles the Go SDK if it is in the same workspace. */
const temporary = join(demo, ".next/openapi-compilers");
rmSync(temporary, { recursive: true, force: true });

/** The demo with another TypeScript. All other packages are the ones of the demo. */
function createApp(name, compiler) {
  const app = join(temporary, name);
  mkdirSync(join(app, "node_modules"), { recursive: true });
  for (const file of ["app", "data", "internal", "lib", "go.mod", "go.sum", "next.config.ts", "package.json", "tsconfig.json"]) {
    cpSync(join(demo, file), join(app, file), { recursive: true });
  }
  // The app has another place in the repo.
  for (const [file, before, after] of [
    ["go.mod", "=> ../../packages/next-bridge/go", `=> ${join(bridge, "go")}`],
    ["next.config.ts", 'join(import.meta.dirname, "../..")', JSON.stringify(repo)],
  ]) {
    const text = readFileSync(join(app, file), "utf8");
    assert(text.includes(before), `${file} has no ${before}`);
    writeFileSync(join(app, file), text.replace(before, () => after));
  }
  for (const entry of readdirSync(join(demo, "node_modules"))) {
    if (entry === "typescript" || entry.startsWith(".")) continue;
    symlinkSync(realpathSync(join(demo, "node_modules", entry)), join(app, "node_modules", entry));
  }
  symlinkSync(compiler, join(app, "node_modules/typescript"));
  return app;
}

function openapi(app) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(bridge, "dist/cli/index.js"), "openapi"], { cwd: app, stdio: ["ignore", "ignore", "pipe"] });
    let errors = "";
    child.stderr.on("data", (chunk) => (errors += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(errors))));
  });
}

try {
  const results = await Promise.allSettled(
    compilers.map(async ({ folder, version }) => {
      const app = createApp(version, folder);
      const started = Date.now();
      await openapi(app);
      assert.equal(readFileSync(join(app, "openapi.json"), "utf8"), golden, `TypeScript ${version} gives another document`);
      console.log(`TypeScript ${version}: the document is the same, after ${((Date.now() - started) / 1000).toFixed(1)} s`);
    }),
  );
  for (const { reason } of results) if (reason) console.error(reason.message.slice(0, 5000));
  process.exitCode = results.some(({ status }) => status === "rejected") ? 1 : 0;
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
