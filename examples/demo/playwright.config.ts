import { defineConfig } from "@playwright/test";

const { DEMO_DEV_URL, DEMO_PROD_URL } = process.env;

/** `pnpm test` starts the servers. */
export default defineConfig({
  testDir: "tests",
  testMatch: "**/*.spec.ts", // the other tests are for Vitest
  timeout: 60_000,
  expect: { timeout: 30_000 }, // `next dev` compiles a route when it is used for the first time
  fullyParallel: true,
  reporter: "list",
  projects: [
    { name: "dev", use: { baseURL: DEMO_DEV_URL } },
    { name: "prod", use: { baseURL: DEMO_PROD_URL } },
  ],
});
