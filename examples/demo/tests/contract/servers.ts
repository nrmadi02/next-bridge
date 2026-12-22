import { join } from "node:path";
import type { Mode } from "./cases";

const { DEMO_DEV_URL, DEMO_PROD_URL, DEMO_CACHED_URL } = process.env;

/** Production with `cacheComponents`, which prerenders every GET handler that it can. */
export const cachedUrl = DEMO_CACHED_URL;

/** Started by scripts/test.mjs. */
export const servers: { mode: Mode; url: string }[] = [];
if (DEMO_DEV_URL) servers.push({ mode: "dev", url: DEMO_DEV_URL });
if (DEMO_PROD_URL) servers.push({ mode: "prod", url: DEMO_PROD_URL });
if (servers.length === 0) throw new Error("Run these tests with `pnpm test`, which starts the servers.");

/** What the servers use instead of the temporary folder of the system. */
export const temporaryFolder = (mode: Mode) => join(import.meta.dirname, "../../.next", `test-tmp-${mode}`);
