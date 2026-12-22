import type { Mode } from "./cases";

const { DEMO_DEV_URL, DEMO_PROD_URL } = process.env;

/** Started by scripts/test.mjs. */
export const servers: { mode: Mode; url: string }[] = [];
if (DEMO_DEV_URL) servers.push({ mode: "dev", url: DEMO_DEV_URL });
if (DEMO_PROD_URL) servers.push({ mode: "prod", url: DEMO_PROD_URL });
if (servers.length === 0) throw new Error("Run these tests with `pnpm test`, which starts the servers.");
