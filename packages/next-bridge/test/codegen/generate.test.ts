import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { emit } from "../../src/codegen/emit";
import { generate } from "../../src/codegen/index";
import type { ScanResult } from "../../src/codegen/ir";
import { copyApp, edit, goldenText, loadScan, removeTemporaryFolders, tsc, writeTsconfig } from "./helpers";

const generated = ".next-bridge/generated";
const goPost = "internal/blog/blog.go";
const tsPost = "app/api/ts/posts/[id]/route.ts";

async function readGenerated(root: string): Promise<Record<string, string>> {
  const names = ["types.d.ts", "manifest.client.ts", "manifest.server.ts", "manifest.direct.ts", "manifest.validators.ts"];
  expect((await readdir(join(root, generated))).sort()).toEqual([...names].sort());
  const contents = await Promise.all(names.map((name) => readFile(join(root, generated, name), "utf8")));
  return Object.fromEntries(names.map((name, index) => [name, contents[index]!]));
}

async function modified(root: string): Promise<bigint[]> {
  const names = (await readdir(join(root, generated))).sort();
  return Promise.all(names.map(async (name) => (await stat(join(root, generated, name), { bigint: true })).mtimeNs));
}

afterAll(removeTemporaryFolders);

describe("generate", { timeout: 120_000 }, () => {
  it("generates an app with both runtimes, and tsc accepts its callers", async () => {
    const root = await copyApp();
    const result = await generate({ root });
    expect(result).toEqual({ diagnostics: [], watch: ["internal/blog", "internal/shop"] });
    const files = await readGenerated(root);
    await expect(goldenText(files)).toMatchFileSnapshot("golden/app.txt");
    // Includes calls that must fail, marked with @ts-expect-error.
    expect(await tsc(root)).toEqual([]);

    const before = await modified(root);
    await generate({ root });
    expect(await modified(root)).toEqual(before);

    await generate({ root, basePath: "/docs", trailingSlash: true });
    const changed = await modified(root);
    expect(changed.filter((time, index) => time !== before[index])).toHaveLength(1);
    expect((await readGenerated(root))["manifest.client.ts"]).toContain('basePath: "/docs",\n  trailingSlash: true,');
  });

  it("keeps the names of guards out of the generated files", async () => {
    const root = await copyApp();
    await generate({ root });
    const files = await readGenerated(root);

    const goRoute = "app/api/go/posts/[id]/route.go";
    await edit(root, "../go-sdk/bridge.go", "func Handle[", "func Before[T any](guard func(context.Context) (T, error)) Option { panic(\"stub\") }\n\nfunc Handle[");
    await writeFile(
      join(root, "app/api/go/posts/[id]/guard.go"),
      `package route\n\nimport "context"\n\nfunc secretGoGuard(context.Context) (bool, error) { return true, nil }\n`,
    );
    await writeFile(join(root, "lib/auth.ts"), `export const secretTsGuard = async () => true as const;\n`);
    const go = await readFile(join(root, goRoute), "utf8");
    await writeFile(join(root, goRoute), go.replace(/(bridge\.Handle\(\w+)/g, "$1, bridge.Before(secretGoGuard)"));
    const ts = await readFile(join(root, tsPost), "utf8");
    await writeFile(
      join(root, tsPost),
      `import { secretTsGuard } from "@/lib/auth";\n${ts.replaceAll("defineHandler({", "defineHandler({ before: secretTsGuard,")}`,
    );

    const scans = new Map<string, ScanResult>();
    expect((await generate({ root, scans })).diagnostics).toEqual([]);
    const guards = [goRoute, tsPost].map((file) => scans.get(file)!.routes.map(({ guard }) => guard));
    expect(new Set(guards[0])).toEqual(new Set(["secretGoGuard"]));
    expect(new Set(guards[1])).toEqual(new Set(["secretTsGuard"]));
    // Also not under another name or as a flag: nothing in the files depends on a guard.
    expect(await readGenerated(root)).toEqual(files);
  });

  it("allows a route to use a client whose direct calls include the route itself", async () => {
    const root = await copyApp();
    await generate({ root });
    await writeFile(
      join(root, "lib/api.server.ts"),
      `import { createServerClient } from "next-go-bridge/client/server";
       import { direct } from "../.next-bridge/generated/manifest.direct";
       import { manifest } from "../.next-bridge/generated/manifest.server";
       export const api = createServerClient(manifest, { direct });`,
    );
    expect((await readGenerated(root))["manifest.direct.ts"]).toContain('"ts.relay.send"');
    expect(await tsc(root)).toEqual([]);
  });

  it("imports the routes of every kind of folder for direct calls", async () => {
    const root = await copyApp();
    await Promise.all(["app", "lib"].map((folder) => rm(join(root, folder), { recursive: true })));
    const folders = ["posts/[id]", "docs/[...slug]", "(shop)/files/[[...path]]", "(shop)/(sale)/cart"];
    for (const [index, folder] of folders.entries()) {
      const param = /(\w+)\]+$/.exec(folder)?.[1];
      await mkdir(join(root, "src/app/api", folder), { recursive: true });
      await writeFile(
        join(root, "src/app/api", folder, "route.ts"),
        `import { defineHandler } from "next-go-bridge/server";
         ${param ? 'import { z } from "zod";' : ""}
         export const GET = defineHandler({ ${param ? `params: z.object({ ${param}: z.any() }), ` : ""}handler: async function read${index}() {} });`,
      );
    }
    await generate({ root });
    const direct = (await readGenerated(root))["manifest.direct.ts"]!;
    for (const folder of folders) expect(direct).toContain(`import("../../src/app/api/${folder}/route")`);
    expect(await tsc(root)).toEqual([]);

    // Proves that tsc resolves the paths.
    for (const folder of folders) await rm(join(root, "src/app/api", folder, "route.ts"));
    const errors = (await tsc(root)).filter((error) => error.startsWith(".next-bridge/generated/manifest.direct.ts"));
    expect(errors).toHaveLength(folders.length);
    for (const error of errors) expect(error).toContain("TS2307");
  });

  it("generates valid declarations, which skipLibCheck would not verify", async () => {
    const root = await copyApp();
    await generate({ root });
    const cases = [
      ...["type-table", "nested-body", "query-array", "domain-error", "catch-all", "optional-catch-all", "no-input"],
      "stream",
    ];
    for (const name of cases) {
      const folder = join(root, "lib/ir", name);
      await mkdir(folder, { recursive: true });
      const output = emit(await loadScan(`${name}.go`), { basePath: "", trailingSlash: false });
      for (const [file, content] of Object.entries(output)) await writeFile(join(folder, file), content);
    }
    // Proves that declarations are checked at all.
    await writeFile(join(root, "lib/ir/broken.d.ts"), "export type Broken = Missing;\n");
    await writeTsconfig(root, { skipLibCheck: false });
    // Next itself has errors in its declarations.
    const errors = (await tsc(root)).filter((error) => !error.startsWith("../"));
    expect(errors).toEqual(["lib/ir/broken.d.ts(1,22): error TS2304: Cannot find name 'Missing'."]);
  });

  it("makes tsc fail in callers when a Go field is renamed", async () => {
    const root = await copyApp();
    await edit(root, goPost, 'json:"title"', 'json:"headline"');
    expect((await generate({ root })).diagnostics).toEqual([]);
    const errors = await tsc(root);
    expect(errors.join("\n")).toMatch(/lib\/caller\.ts\(\d+,\d+\): error TS2339: Property 'title' does not exist/);
    expect(errors.filter((error) => !error.startsWith("lib/caller.ts"))).toEqual([]);
  });

  it("makes tsc fail when the keys of a params schema do not match the folders", async () => {
    const schemas: [schema: string, valid: boolean][] = [
      ["z.object({ slug: z.string() })", false],
      ["z.object({ id: z.string(), slug: z.string() })", false],
      ["z.object({})", false],
      ["z.union([z.object({ id: z.string() }), z.object({ slug: z.string() })])", false],
      ["z.object({ id: z.string() })", true],
      ["z.looseObject({ id: z.string() })", true],
      ["z.record(z.string(), z.string())", true],
      ["z.any()", true],
    ];
    const root = await copyApp();
    await Promise.all(["app/api", "lib"].map((folder) => rm(join(root, folder), { recursive: true })));
    for (const [index, [schema]] of schemas.entries()) {
      const folder = join(root, `app/api/case${index}/[id]`);
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "route.ts"),
        `import { defineHandler } from "next-go-bridge/server";
         import { z } from "zod";
         export const GET = defineHandler({ params: ${schema}, handler: async function read() {} });`,
      );
    }
    const { diagnostics } = await generate({ root });
    expect(diagnostics.map(({ code }) => code)).toEqual(schemas.map(() => "inline-schema"));
    const errors = await tsc(root);
    const reported = errors.map((error) => {
      expect(error).toMatch(/^\.next-bridge\/generated\/manifest\.client\.ts.*the keys of the .* folders: .*id/);
      return Number(/GET \/api\/case(\d+)\/\[id\]/.exec(error)?.[1]);
    });
    expect(reported).toEqual(schemas.flatMap(([, valid], index) => (valid ? [] : [index])));
  });

  it("keeps the last output if there is an error", async () => {
    const root = await copyApp();
    await generate({ root });
    const before = [await readGenerated(root), await modified(root)];

    await edit(root, goPost, "Title     string", "Title     Missing");
    await edit(root, tsPost, "async function getById(", "async function (");
    await edit(root, "app/api/ts/relay/route.ts", "async function send(", "async function then(");
    const { diagnostics } = await generate({ root });
    // From the Go scanner, the TS scanner, and validation, sorted by file.
    expect(diagnostics.map(({ file, code }) => [file, code])).toEqual([
      ["app/api/ts/posts/[id]/route.ts", "anonymous-handler"],
      ["app/api/ts/relay/route.ts", "reserved-name"],
      ["internal/blog/blog.go", "invalid-source"],
    ]);
    expect([await readGenerated(root), await modified(root)]).toEqual(before);
  });

  it("reports two files for one URL, also if one of them does not use the SDK", async () => {
    const root = await copyApp();
    await generate({ root });
    const before = await readGenerated(root);
    const plain = {
      "app/api/go/posts/route.ts": "export const DELETE = () => new Response();\n",
      "app/api/ts/(other)/relay/route.go": "package route\n",
      // Not routed: private, intercepting, and below src/app although app exists.
      "app/api/ts/_relay/route.ts": "",
      "app/api/ts/(.)relay/route.ts": "",
      "src/app/api/ts/relay/route.ts": "",
      // Another URL in the same group.
      "app/api/ts/(other)/more/route.ts": "",
    };
    for (const [file, content] of Object.entries(plain)) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), content);
    }
    for (const scans of [undefined, new Map()]) {
      const { diagnostics } = await generate({ root, scans });
      expect(diagnostics.map(({ code, file, line }) => [code, file, line])).toEqual([
        ["duplicate-route", "app/api/go/posts/route.ts", 1],
        ["duplicate-route", "app/api/ts/relay/route.ts", 1],
      ]);
    }
    expect(await readGenerated(root)).toEqual(before);
  });

  it("warns about a Validate that the SDK does not call", async () => {
    const root = await copyApp();
    const file = "app/api/go/checked/route.go";
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(
      join(root, file),
      `package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Post struct {
	Title string \`json:"title"\`
}

func (p Post) Validate() error { return nil }

type CreateReq struct {
	Body Post
}

func create(ctx context.Context, req CreateReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) { bridge.Handle(create)(w, r) }
`,
    );
    expect((await generate({ root })).diagnostics).toEqual([
      {
        severity: "warning",
        code: "uncalled-validate-method",
        message: "next-bridge does not call the method Validate of Post. It only calls the one of the request type CreateReq.",
        hint: "Call it in a method of the request type: func (r CreateReq) Validate() error { return r.Body.Validate() }",
        file,
        line: 17,
      },
    ]);
    expect((await readGenerated(root))["types.d.ts"]).toContain("checked: {");
  });

  it("writes output if there are only warnings", async () => {
    const root = await copyApp();
    await edit(root, goPost, "Total int ", "Total int64 ");
    const { diagnostics } = await generate({ root });
    expect(diagnostics.map(({ severity, code }) => [severity, code])).toEqual([["warning", "int64-precision"]]);
    await readGenerated(root);
  });
});
