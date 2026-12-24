#!/usr/bin/env node
import { parseArgs } from "node:util";
import { gen } from "./gen";
import { init } from "./init";
import { routes } from "./routes";

const usage = `Usage: next-go-bridge <command>

Run it in the folder with next.config.

Commands:
  init             Set up next-bridge in the app. Safe to run again
  gen              Generate the types and the client from the route files
  routes           List all operations and their guards. With --json, print them as JSON
  openapi [file]   Write an OpenAPI 3.1 document of all operations, by default to openapi.json
`;

/** Each command gets the app folder and returns whether it succeeded. */
const commands: Record<string, (root: string, options: { json: boolean; file?: string }) => Promise<boolean>> = {
  init,
  gen,
  routes,
  // Loaded only here, because no other command needs it.
  openapi: async (root, { file }) => (await import("./openapi")).openapi(root, file),
};

async function main(): Promise<boolean> {
  let name: string | undefined;
  let file: string | undefined;
  let json = false;
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { help: { type: "boolean", short: "h" }, json: { type: "boolean", default: false } },
    });
    if (values.help) {
      console.log(usage);
      return true;
    }
    json = values.json;
    name = positionals[0];
    if (name === undefined) throw new Error("Missing command.");
    if (!Object.hasOwn(commands, name)) throw new Error(`Unknown command "${name}".`);
    if (json && name !== "routes") throw new Error('The option "--json" only works with "routes".');
    const rest = positionals.slice(1);
    if (name === "openapi") file = rest.shift();
    if (rest.length > 0) throw new Error(`Unexpected argument "${rest[0]}".`);
  } catch (error) {
    console.error(`next-bridge: ${(error as Error).message}\n\n${usage}`);
    return false;
  }

  try {
    return await commands[name]!(process.cwd(), { json, file });
  } catch (error) {
    // Expected errors explain themselves. The stack only helps with a bug in next-bridge.
    const { message, stack } = error as Error;
    console.error(message.startsWith("next-bridge: ") ? message : stack);
    return false;
  }
}

const code = (await main()) ? 0 : 1;
// next.config may have left something running, such as a timer or a database connection. Output to a
// pipe can still be pending, and an empty write is called back after it.
process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
