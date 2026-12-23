import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": import.meta.dirname } }, // as in tsconfig.json, for the generated validators
  test: { include: ["tests/**/*.test.ts"], testTimeout: 60_000, reporters: ["default"] },
});
