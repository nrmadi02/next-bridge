import { createHash } from "node:crypto";
import type { Outcome, Runtime } from "../../lib/calls";
import { generate } from "../../lib/files";

/** The outcomes of `runCalls`, for both runtimes, if every call reaches the server. */
export const expected: Outcome[] = [
  { call: "list", result: { titles: ["Hello from both runtimes"], total: 2 } },
  {
    call: "getById with the short form",
    result: { title: "Hello from both runtimes", note: null, tags: ["intro", "shared"] },
  },
  { call: "create.withMeta", result: { status: 201, sameId: true, version: 1, note: null } },
  { call: "update", result: { title: "Changed ✓", note: "a note", version: 2, edited: true } },
  {
    call: "update with an old version",
    result: { code: "VERSION_CONFLICT", status: 409, data: { current: 2 }, current: 2 },
  },
  { call: "update of a locked post", result: { code: "POST_LOCKED", status: 423 } },
  { call: "remove", result: { data: "nothing" } },
  { call: "remove again", result: { code: "NOT_FOUND", status: 404 } },
  { call: "isError", result: true },
  {
    call: "create with invalid input",
    result: { code: "VALIDATION_ERROR", status: 400, paths: ["body.title", "body.tags.1"] },
  },
  { call: "catch-all", result: { path: ["a/b", "c d", "é%"] } },
  { call: "empty optional catch-all", result: { slug: [] } },
  {
    call: "error with data",
    result: { code: "OUT_OF_STOCK", status: 409, data: { available: 2, warehouses: [] } },
  },
  { call: "error without data", result: { code: "TEAPOT", status: 418 } },
  { call: "query", result: { q: "a&b=c +", page: 2, strict: false, tags: [], labels: ["x", "y"] } },
  { call: "stream", result: ["a", "stream", "of", "words"] },
  { call: "stream, left early", result: { index: 1, text: "mind" } },
  {
    call: "stream with an error",
    result: { received: [], status: 422, message: "The answer was stopped by a filter", word: "secret" },
  },
  {
    call: "stream with an error",
    result: { received: ["this", "is"], status: 200, message: "The answer was stopped by a filter", word: "secret" },
  },
  {
    call: "upload",
    result: {
      tags: ["a", "b"],
      file: {
        filename: "Größe ✓.bin",
        contentType: "application/x-demo",
        size: 200_000,
        sha256: createHash("sha256").update(generate(200_000)).digest("hex"),
      },
      photos: ["blob", "Größe ✓.bin"],
    },
  },
  { call: "upload with invalid input", result: { code: "VALIDATION_ERROR", status: 400, paths: ["title"] } },
  { call: "download", result: { filename: "Größe ✓.bin", contentType: "application/octet-stream", sameContent: true } },
  { call: "download with an error", result: { code: "OUT_OF_STOCK", status: 409, data: { available: 2 } } },
  { call: "download that fails", result: { code: "NETWORK_ERROR", status: 200 } },
];

/** The same for the browser client with validators. An invalid input has no status, because it is not sent. */
export function expectedWithValidators(runtime: Runtime): Outcome[] {
  // The schema of the upload in TypeScript is in the route file, so only the server checks it.
  const stopped = ["create with invalid input", ...(runtime === "go" ? ["upload with invalid input"] : [])];
  return expected.map(({ call, result }) => ({
    call,
    result: stopped.includes(call) ? { ...(result as object), status: undefined } : result,
  }));
}
