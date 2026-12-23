import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // Outside a React Server environment, "server-only" throws on import.
      "server-only": fileURLToPath(new URL("./node_modules/server-only/empty.js", import.meta.url)),
    },
  },
  test: {
    // The messages name the package manager that started the process, and that must not depend on who runs the tests.
    env: { npm_config_user_agent: "npm/10.9.9 node/v22.12.0" },
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    exclude: ["**/node_modules/**", "test/fixtures/**"],
  },
});
