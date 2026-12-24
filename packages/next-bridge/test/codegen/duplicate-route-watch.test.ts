import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { Watcher } from "../../src/config/watch";
import { createGoApp, generated, installPackage, removePackage, until } from "../config/helpers";
import { edit, removeTemporaryFolders } from "./helpers";

const messages: string[] = [];

beforeAll(installPackage, 60_000);
beforeEach(() => {
  messages.length = 0;
  for (const method of ["log", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => void messages.push(args.join(" ")));
  }
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => Promise.all([removePackage(), removeTemporaryFolders()]));

/** Like `next dev`, which looks again after a while for what the system does not report. */
async function watchApp(root: string): Promise<void> {
  const watcher = new Watcher({ root, goRoutes: true });
  const timer = setInterval(() => void watcher.update(), 2_000);
  onTestFinished(() => {
    clearInterval(timer);
    watcher.close();
  });
  await watcher.update();
}

const relay = "app/api/ts/relay/route.ts";
const fixed = "next-bridge: the errors are fixed, and the types are up to date.";

it("recovers when one of two files for a URL is deleted", { timeout: 300_000 }, async () => {
  const root = await createGoApp();
  await watchApp(root);
  expect(messages).toEqual([]);
  expect(await generated(root)).toContain("send: Operation");

  // A second file with another name for its operation.
  const twin = "app/api/ts/(other)/relay";
  await mkdir(join(root, twin), { recursive: true });
  await cp(join(root, "app/api/ts/relay"), join(root, twin), { recursive: true });
  await edit(root, `${twin}/route.ts`, "function send(", "function forward(");
  await until(() => messages.length > 0);
  await until(() => messages.some((text) => text.includes(`error: ${relay}:1: The URL /api/ts/relay already belongs to ${twin}/route.ts.`)));
  expect(await generated(root)).not.toContain("forward: Operation");

  // The old file is deleted, as in a move from one to the other.
  messages.length = 0;
  await rm(join(root, relay));
  await until(() => messages.includes(fixed));
  expect(await generated(root)).toContain("forward: Operation");
  expect(await generated(root)).not.toContain("send: Operation");

  // From TS to Go, first without the SDK, so that route.go has no operation.
  messages.length = 0;
  const go = (body: string, imports = "") => `package route

import (
	"net/http"
${imports})

${body}
`;
  await writeFile(join(root, twin, "route.go"), go("func GET(w http.ResponseWriter, r *http.Request) {}"));
  await until(() => messages.length > 0);
  expect(messages[0]).toContain(`error: ${twin}/route.ts:1: The URL /api/ts/relay already belongs to ${twin}/route.go.`);
  await writeFile(
    join(root, twin, "route.go"),
    go(
      `func pass(ctx context.Context, req bridge.Empty) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) { bridge.Handle(pass)(w, r) }`,
      `	"context"
	bridge "github.com/nrmadi02/next-bridge/go"
`,
    ),
  );
  await rm(join(root, twin, "route.ts"));
  await until(() => messages.includes(fixed));
  await until(async () => (await generated(root)).includes("pass: Operation"));
  expect(await generated(root)).not.toContain("forward: Operation");
});
