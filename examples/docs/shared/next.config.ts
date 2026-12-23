import { join } from "node:path";
import type { NextConfig } from "next";
import { withNextBridge } from "next-go-bridge/config";

const nextConfig: NextConfig = {
  // create-next-app turns this on for new apps.
  cacheComponents: true,
  // scripts/test.mjs also runs the examples from a standalone build.
  output: process.env.DOCS_OUTPUT === "standalone" ? "standalone" : undefined,
  experimental: { goRoutes: true, agentUpgrade: false },
  agentRules: false,
  // The workspace root, because `next-go-bridge` is linked from packages/.
  turbopack: { root: join(import.meta.dirname, "../../../..") },
};

export default withNextBridge(nextConfig);
