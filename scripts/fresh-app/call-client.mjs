// Calls both routes with lib/api.client.ts of the app, as a browser would. Runs in the folder of the
// app, with the URL of the server as argument. Node removes the types, but does not add extensions.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".")) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});
globalThis.location = new URL(process.argv[2]);

const { api } = await import(pathToFileURL(join(process.cwd(), "lib/api.client.ts")).href);
for (const [runtime, name] of [["go", "Go"], ["ts", "TypeScript"]]) {
  const { getById } = api[runtime].people;
  assert.deepEqual(await getById("a/b ✓"), { id: "a/b ✓", name });
  const result = await getById.safe("x");
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "VALIDATION_ERROR");
}
