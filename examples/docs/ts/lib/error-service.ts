import { appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A real app calls the SDK of its service here. This writes to a file, for tests/examples.spec.ts. */
export async function report(error: unknown, details: { method: string; path: string }) {
  await appendFile(join(tmpdir(), "next-bridge-docs-errors.log"), `${JSON.stringify({ error: String(error), ...details })}\n`);
}
