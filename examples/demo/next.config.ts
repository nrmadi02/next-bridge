import { join } from "node:path";
import { withNextBridge } from "next-bridge/config";

export default withNextBridge({
  // The tests use folders of their own, so they can run next to `pnpm dev`.
  distDir: process.env.DEMO_DIST_DIR || ".next",
  // Next adds the types in distDir to the tsconfig, so the tests also use a tsconfig of their own.
  typescript: { tsconfigPath: process.env.DEMO_TSCONFIG || "tsconfig.json" },
  experimental: { goRoutes: true, agentUpgrade: false },
  agentRules: false,
  // The workspace root, because `next-bridge` is linked from packages/.
  turbopack: { root: join(import.meta.dirname, "../..") },
});
