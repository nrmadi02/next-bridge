import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Json = Record<string, any>;

export const folder = join(import.meta.dirname, "../../.next");

/** Written by scripts/test.mjs, with `next-go-bridge openapi`. */
export const readDocument = (): Json => JSON.parse(readFileSync(join(folder, "openapi.json"), "utf8"));

/** Follows a "$ref" to another place in the document. */
export function resolveRef(document: Json, value: Json): Json {
  if (typeof value.$ref !== "string") return value;
  const target = value.$ref.split("/").slice(1).reduce((at: Json, name: string) => at?.[name], document);
  if (!target) throw new Error(`${value.$ref} does not exist`);
  return target;
}
