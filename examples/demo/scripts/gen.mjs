// Generates .next-bridge/generated. `withNextBridge` and the CLI will replace this script in stage 2.
import { join } from "node:path";
// Not in the exports of the package yet, so this needs `pnpm build` in the root of the repo.
import { generate } from "../../../packages/next-bridge/dist/codegen/index.js";

const { diagnostics } = await generate({ root: join(import.meta.dirname, "..") });
for (const { severity, file, line, message, hint } of diagnostics) {
  console.error(`${severity}: ${file}:${line}: ${message}${hint ? `\n  ${hint}` : ""}`);
}
if (diagnostics.some(({ severity }) => severity === "error")) process.exit(1);
