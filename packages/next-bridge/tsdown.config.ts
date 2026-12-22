import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    "server/index": "src/server/index.ts",
    "client/index": "src/client/index.ts",
    "client/server": "src/client/server.ts",
    "config/index": "src/config/index.ts",
    // The `next-go-bridge` command.
    "cli/index": "src/cli/index.ts",
    // Internal: used by the demo, not part of the public exports.
    "codegen/index": "src/codegen/index.ts",
  },
  format: "esm",
  platform: "neutral",
  target: "es2022",
  dts: true,
  fixedExtension: false,
});
