// Makes the app that goes into the image: a new Next.js app with the packed package, installed by npm.
import assert from "node:assert/strict";
import { copyFileSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { docker } from "./dockerfile.mjs";

const here = import.meta.dirname;
const repo = join(here, "../..");
const demo = JSON.parse(readFileSync(join(repo, "examples/demo/package.json"), "utf8"));

export const TARBALL = "next-go-bridge.tgz";

/** The environment of a user's terminal, not of a script that pnpm started in this repo. */
export function userEnv(temporary) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(npm_|PNPM_SCRIPT|PNPM_PACKAGE_NAME$|INIT_CWD$|NODE_ENV$|NODE_PATH$|PORT$|NEXT_BRIDGE_|GOPACKAGESDRIVER$)/.test(name),
    ),
  );
  return {
    ...env,
    PATH: env.PATH.split(delimiter).filter((folder) => !/[\\/](node_modules[\\/]\.bin|node-gyp-bin)$/.test(folder)).join(delimiter),
    NEXT_TELEMETRY_DISABLED: "1",
    // create-next-app saves its options here, instead of in the home folder.
    NEXT_PRIVATE_TEST_CONFIG_DIR: join(temporary, "preferences"),
    // create-next-app makes a commit, which must not depend on the user.
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
}

/** Returns the folder of the app. `run(command, args, options)` runs a command, and throws if it fails. */
export async function createApp(temporary, run) {
  const env = userEnv(temporary);
  const app = join(temporary, "app");
  const sdk = join(repo, "packages/next-bridge");
  await run("pnpm", ["build"], { cwd: sdk });
  await run("pnpm", ["pack", "--pack-destination", temporary], { cwd: sdk });
  const { version } = JSON.parse(readFileSync(join(sdk, "package.json"), "utf8"));

  const create = ["--yes", `create-next-app@${demo.dependencies.next}`, "app", "--yes", "--use-npm", "--no-agent-feedback"];
  await run("npx", create, { cwd: temporary, env });
  // In the folder of the app, because Docker only sees that one.
  copyFileSync(join(temporary, `next-go-bridge-${version}.tgz`), join(app, TARBALL));
  await run("npm", ["install", `./${TARBALL}`, `zod@${demo.dependencies.zod}`], { cwd: app, env });
  await run("npx", ["next-go-bridge", "init"], { cwd: app, env });

  const config = join(app, "next.config.ts");
  const before = readFileSync(config, "utf8");
  const after = before.replace(/(const nextConfig: NextConfig = \{\n)/, '$1  output: "standalone",\n');
  assert.notEqual(after, before, `next.config.ts looks different than expected:\n${before}`);
  writeFileSync(config, after);

  for (const template of ["../fresh-app/template", "template"]) cpSync(join(here, template), app, { recursive: true });
  copyFileSync(join(docker, ".dockerignore"), join(app, ".dockerignore"));
  // For the checks, which call the routes with lib/api.client.ts of this folder.
  await run("npx", ["next-go-bridge", "gen"], { cwd: app, env });
  return app;
}
