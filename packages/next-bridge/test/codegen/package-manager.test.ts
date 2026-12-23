import { afterEach, describe, expect, it, vi } from "vitest";
import { initCommand } from "../../src/codegen/package-manager";

afterEach(() => void vi.unstubAllEnvs());

describe("initCommand", () => {
  // What the package managers really send.
  it.each([
    ["npm/10.9.9 node/v22.23.4 darwin arm64 workspaces/false", "npx next-go-bridge init"],
    ["pnpm/10.34.9 npm/? node/v22.23.4 darwin arm64", "pnpm exec next-go-bridge init"],
    ["yarn/1.22.22 npm/? node/v22.23.4 darwin arm64", "yarn next-go-bridge init"],
    ["yarn/4.19.0 npm/? node/v22.23.4 darwin arm64", "yarn next-go-bridge init"],
    ["bun/1.4.0 npm/? node/v26.3.0 darwin arm64", "bunx next-go-bridge init"],
    ["cnpm/9.4.0 npm/? node/v22.23.4 darwin arm64", "npx next-go-bridge init"],
    ["", "npx next-go-bridge init"],
    [undefined, "npx next-go-bridge init"],
  ])("%s", (userAgent, command) => {
    vi.stubEnv("npm_config_user_agent", userAgent);
    expect(initCommand()).toBe(command);
  });
});
