import { defineConfig } from "@playwright/test";

/** `pnpm test` starts the server. */
export default defineConfig({
  testDir: "tests",
  reporter: "list",
  use: { baseURL: process.env.DOCS_URL },
});
