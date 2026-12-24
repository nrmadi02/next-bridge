// Makes a client in TypeScript and one in Go from the OpenAPI document of the demo, and calls running servers:
//
//   node scripts/openapi/clients.mjs <url>...
//
// `pnpm --filter demo test` writes the document, starts the servers, and runs this. The versions of the generators are
// pinned in examples/demo/package.json and in go/go.mod.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dirname;
const demo = join(here, "../../examples/demo");
const document = join(demo, ".next/openapi.json");
/** Inside the demo, so the client in TypeScript finds the packages of the demo. */
const work = join(demo, ".next/openapi-clients");
const urls = process.argv.slice(2);
if (urls.length === 0) throw new Error("Usage: node scripts/openapi/clients.mjs <url>...");

function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "inherit", "inherit"] });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${command} ${args.join(" ")} failed with the exit code ${code}`))));
  });
}
const bin = (name) => join(demo, "node_modules/.bin", name);

async function typescript() {
  const folder = join(work, "typescript");
  await run(bin("openapi-typescript"), [document, "--output", "schema.d.ts"], folder);
  await run(bin("tsc"), ["--project", "tsconfig.json"], folder);
  await run(process.execPath, ["client.ts", ...urls], folder);
}

async function go() {
  const folder = join(work, "go");
  const { paths, ...others } = JSON.parse(readFileSync(document, "utf8"));
  // The generator does not escape the names of the fields in these routes, which are extreme on purpose.
  const supported = Object.entries(paths).filter(([path]) => !path.startsWith("/api/conformance/"));
  writeFileSync(join(folder, "openapi.json"), JSON.stringify({ ...others, paths: Object.fromEntries(supported) }));
  mkdirSync(join(folder, "api"));
  await run("go", ["tool", "oapi-codegen", "-package", "api", "-generate", "types,client", "-o", "api/api.gen.go", "openapi.json"], folder);
  await run("go", ["vet", "./..."], folder);
  await run("go", ["run", ".", ...urls], folder);
}

rmSync(work, { recursive: true, force: true });
for (const name of ["typescript", "go"]) cpSync(join(here, name), join(work, name), { recursive: true });
const results = await Promise.allSettled([typescript(), go()]);
for (const { reason } of results) if (reason) console.error(reason.message);
process.exitCode = results.some(({ status }) => status === "rejected") ? 1 : 0;
