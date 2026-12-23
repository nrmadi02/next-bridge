import { existsSync } from "node:fs";
import { join } from "node:path";

const runners: Record<string, string | undefined> = { pnpm: "pnpm exec", yarn: "yarn", bun: "bunx" };

/** For messages. Every package manager puts its name in this variable for the commands and scripts that it starts. */
export function initCommand(): string {
  const [name = ""] = (process.env.npm_config_user_agent ?? "").split("/");
  return `${runners[name] ?? "npx"} next-go-bridge init`;
}

/** The error if next-go-bridge is in no node_modules of `folders`, which are `root` and all folders above it. */
export function notInstalled(root: string, folders: string[]): Error {
  const folder = folders.find((folder) => existsSync(join(folder, ".pnp.cjs")));
  return new Error(
    folder
      ? `next-bridge: Yarn installs the packages of ${folder} with Plug'n'Play, without a node_modules folder. ` +
          "Turbopack and Go cannot use them like that. " +
          `Add "nodeLinker: node-modules" to ${join(folder, ".yarnrc.yml")}, run "yarn install", then try again.`
      : `next-bridge: the next-go-bridge package is not installed in ${root}. Install it, then try again.`,
  );
}
