// Calls all routes with lib/api.client.ts of the app, as a browser would. Runs in the folder of the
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
  // The rules of Go run before the request. The schema is written in the route file, so only the server has it.
  assert.equal(result.error.status, runtime === "go" ? undefined : 400);
  const response = await fetch(new URL(getById.url("x"), location.href));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "VALIDATION_ERROR");

  const { count } = api[runtime].count;
  const values = [];
  for await (const { value } of count.stream({ to: 2 })) values.push(value);
  assert.deepEqual(values, [0, 1]);
  await assert.rejects(
    async () => {
      for await (const { value } of count.stream({ to: 9 })) values.push(value);
    },
    (error) => count.isError(error, "TOO_FAR"),
  );
  assert.deepEqual(values, [0, 1, 0, 1, 2]);
}
