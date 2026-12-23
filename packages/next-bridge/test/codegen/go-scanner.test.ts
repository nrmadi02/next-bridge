import { existsSync } from "node:fs";
import { chmod, cp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { generate } from "../../src/codegen/index";
import { copyApp, edit, packageRoot, removeTemporaryFolders, temporaryFolder } from "./helpers";

// These tests change PATH, so they do not run concurrently.
vi.setConfig({ testTimeout: 120_000 });
afterEach(() => vi.unstubAllEnvs());
afterAll(removeTemporaryFolders);

const cacheOf = (root: string) => readdir(join(root, ".next-bridge/cache"));

/** Puts a `go` command first in PATH that runs `script` and then the real one. */
async function wrapGo(script: string): Promise<void> {
  const folder = await temporaryFolder();
  await writeFile(join(folder, "go"), `#!/bin/sh\n${script}\nPATH="\${PATH#*:}"\nexec go "$@"\n`);
  await chmod(join(folder, "go"), 0o755);
  vi.stubEnv("PATH", `${folder}:${process.env.PATH}`);
}

it("compiles the scanner once for each version of Go", async () => {
  const root = await copyApp();
  await generate({ root });
  const [binary, ...rest] = await cacheOf(root);
  expect(binary).toMatch(/^go-scanner-[0-9a-f]{16}$/);
  expect(rest).toEqual([]);
  const { mtimeNs } = await stat(join(root, ".next-bridge/cache", binary!), { bigint: true });
  await generate({ root });
  expect((await stat(join(root, ".next-bridge/cache", binary!), { bigint: true })).mtimeNs).toBe(mtimeNs);

  await wrapGo('if [ "$1 $2" = "env GOVERSION" ]; then go() { :; }; PATH="${PATH#*:}" command go "$@" | sed "1s/$/-other/"; exit; fi');
  await generate({ root });
  const other = await cacheOf(root);
  expect(other).toHaveLength(1);
  expect(other).not.toEqual([binary]);
});

it("uses the same Go as Next", async () => {
  const root = await copyApp();
  const { TURBOPACK_GO, PATH } = process.env;
  const real = TURBOPACK_GO || (PATH ?? "").split(":").map((folder) => join(folder, "go")).find((file) => existsSync(file))!;
  await wrapGo("echo 'the go in PATH was used' >&2; exit 1");
  vi.stubEnv("TURBOPACK_GO", real);
  vi.stubEnv("GOTOOLCHAIN", "go1.0.0-missing");
  expect((await generate({ root })).diagnostics.filter(({ severity }) => severity === "error")).toEqual([]);
});

it("says that Go is too old", async () => {
  const root = await copyApp();
  await wrapGo("echo go1.25.5; exit");
  await expect(generate({ root })).rejects.toThrow("next-bridge: Go 1.25.5 is too old.");
});

it("compiles the scanner again when its source changes", async () => {
  // A copy of the package, because the source is found relative to the code.
  const copy = await temporaryFolder();
  await Promise.all([
    cp(join(packageRoot, "src"), join(copy, "src"), { recursive: true }),
    cp(join(packageRoot, "go-scanner"), join(copy, "go-scanner"), { recursive: true }),
    symlink(join(packageRoot, "node_modules"), join(copy, "node_modules")),
  ]);
  const { generate }: typeof import("../../src/codegen/index") = await import(join(copy, "src/codegen/index.ts"));
  const root = await copyApp();
  await generate({ root });
  const before = await cacheOf(root);

  await edit(copy, "go-scanner/main.go", "result, err := scan(input.Root, input.Files)", 'result, err := scan(input.Root, nil)');
  expect((await generate({ root })).watch).toEqual([]);
  expect(await cacheOf(root)).not.toEqual(before);

  await edit(copy, "go-scanner/main.go", "scan(input.Root, nil)", 'scan(input.Root, input.Files[len(input.Files)+1:])');
  await expect(generate({ root })).rejects.toThrow(/go-scanner-[0-9a-f]{16}" failed \(exit code 2\)[^]*slice bounds/);

  await writeFile(join(copy, "go-scanner/main.go"), "package main\n\nbroken\n");
  await expect(generate({ root })).rejects.toThrow(/"go build .*" failed \(exit code 1\)[^]*main\.go:3:1: syntax error/);
  expect((await cacheOf(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

it("compiles for this machine, whatever the app is deployed to", async () => {
  vi.stubEnv("GOOS", "plan9");
  vi.stubEnv("GOARCH", "386");
  vi.stubEnv("GOFLAGS", "-mod=vendor");
  const root = await copyApp();
  await rm(join(root, "app/api/go"), { recursive: true });
  await mkdir(join(root, "app/api/plain"));
  // Not a next-bridge route, so only the scanner itself has to run.
  await writeFile(join(root, "app/api/plain/route.go"), "package route\n");
  await rm(join(root, "app/api/ts/posts"), { recursive: true });
  expect((await generate({ root })).diagnostics).toEqual([]);
});

it("explains that Go is missing, but only if there is a route.go", async () => {
  const root = await copyApp();
  vi.stubEnv("PATH", await temporaryFolder());
  await expect(generate({ root })).rejects.toThrow(
    'next-bridge: app/api/go/posts/[id]/route.go needs Go, but the "go" command was not found.',
  );
  await rm(join(root, "app/api/go"), { recursive: true });
  expect(await generate({ root })).toEqual({ diagnostics: [], watch: [] });
  expect(await readFile(join(root, ".next-bridge/generated/types.d.ts"), "utf8")).toContain("interface Api");
  await expect(cacheOf(root)).rejects.toThrow("ENOENT");
});

it("generates an empty Api for an app without routes", async () => {
  const root = await temporaryFolder();
  await generate({ root });
  const types = await readFile(join(root, ".next-bridge/generated/types.d.ts"), "utf8");
  expect(types).toBe("/* eslint-disable */\n// Generated by next-bridge. Do not edit.\n\nexport interface Api {}\n");
});
