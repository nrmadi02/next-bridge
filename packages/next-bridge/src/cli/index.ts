#!/usr/bin/env node
import { parseArgs } from "node:util";
import { gen } from "./gen";
import { init } from "./init";

const usage = `Usage: next-go-bridge <command>

Run it in the folder with next.config.

Commands:
  init   Set up next-bridge in the app. Safe to run again
  gen    Generate the types and the client from the route files
`;

/** Each command gets the app folder and returns whether it succeeded. */
const commands: Record<string, (root: string) => Promise<boolean>> = { init, gen };

async function main(): Promise<boolean> {
  let name: string | undefined;
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { help: { type: "boolean", short: "h" } },
    });
    if (values.help) {
      console.log(usage);
      return true;
    }
    name = positionals[0];
    if (name === undefined) throw new Error("Missing command.");
    if (!Object.hasOwn(commands, name)) throw new Error(`Unknown command "${name}".`);
    if (positionals.length > 1) throw new Error(`Unexpected argument "${positionals[1]}".`);
  } catch (error) {
    console.error(`next-bridge: ${(error as Error).message}\n\n${usage}`);
    return false;
  }

  try {
    return await commands[name]!(process.cwd());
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
