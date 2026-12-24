// Runs everything: types, contract tests, browser tests, and the OpenAPI document, in development and in production.
import { join } from "node:path";
import { root, run, startServer, stopServers } from "./servers.mjs";

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => stopServers().finally(() => process.exit(1)));
}

const TRANSPORT = "tests/contract/transport.test.ts";
const EXCHANGES = "tests/openapi/exchanges.test.ts";
let failed = false;
/** Lets the other steps finish, so one run shows all failures. */
const step = (promise) =>
  promise.catch((error) => {
    failed = true;
    console.error(error.message);
  });

try {
  // For tsc. The servers generate the code themselves. `next-go-bridge openapi` also runs `gen`, but pnpm only links
  // that command if the package was built before the installation.
  await run("openapi", "node", ["node_modules/next-go-bridge/dist/cli/index.js", "openapi", ".next/openapi.json"]);
  const typecheck = step(run("tsc", "tsc", ["--noEmit"]));
  const [dev, prod, cached] = await Promise.all([startServer("dev"), startServer("prod"), startServer("cached")]);
  const env = { DEMO_DEV_URL: dev, DEMO_PROD_URL: prod, DEMO_CACHED_URL: cached };
  await Promise.all([
    typecheck,
    step(run("vitest", "vitest", ["run", "--exclude", TRANSPORT, "--exclude", EXCHANGES], env)),
    step(run("playwright", "playwright", ["test"], env)),
    step(run("openapi clients", "node", [join(root, "../../scripts/openapi/clients.mjs"), dev, prod])),
  ]);
  // Alone, because its load makes `next dev` so slow that a browser test clicks before React is ready.
  await step(run("vitest, transport", "vitest", ["run", TRANSPORT], env));
  // Last, because it is about the requests of all tests.
  await step(run("vitest, exchanges", "vitest", ["run", EXCHANGES], env));
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await stopServers();
}
console.log(failed ? "\nFailed." : `\nPassed. The logs of the servers are in ${root}/.next/test-logs.`);
process.exit(failed ? 1 : 0);
