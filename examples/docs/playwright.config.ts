import { defineConfig } from "@playwright/test";

/** `pnpm test` starts the server. */
export default defineConfig({
  testDir: "tests",
  reporter: "list",
  use: {
    baseURL: process.env.DOCS_URL,
    // A name that looks public, for tests/openapi.spec.ts. It never leaves this computer.
    launchOptions: { args: ["--host-resolver-rules=MAP app.example.com 127.0.0.1"] },
  },
});
