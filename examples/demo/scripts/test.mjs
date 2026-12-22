// Runs everything: types, contract tests, and browser tests, in development and in production.
import { root, run, startServer, stopServers } from "./servers.mjs";

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => stopServers().finally(() => process.exit(1)));
}

let failed = false;
/** Lets the other steps finish, so one run shows all failures. */
const step = (promise) =>
  promise.catch((error) => {
    failed = true;
    console.error(error.message);
  });

try {
  await run("gen", "node", ["scripts/gen.mjs"]);
  // Next.js does not download Go modules.
  await run("go mod download", "go", ["mod", "download"]);
  const typecheck = step(run("tsc", "tsc", ["--noEmit"]));
  const [dev, prod] = await Promise.all([startServer("dev"), startServer("prod")]);
  const env = { DEMO_DEV_URL: dev, DEMO_PROD_URL: prod };
  await Promise.all([
    typecheck,
    step(run("vitest", "vitest", ["run"], env)),
    step(run("playwright", "playwright", ["test"], env)),
  ]);
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await stopServers();
}
console.log(failed ? "\nFailed." : `\nPassed. The logs of the servers are in ${root}/.next/test-logs.`);
process.exit(failed ? 1 : 0);
