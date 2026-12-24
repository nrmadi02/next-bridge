import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Diagnostic, RouteIR, ScanResult } from "../../src/codegen/ir";
import { scanTsSource } from "../../src/codegen/scan-ts";
import { mapRoutePath, validate as validateFiles } from "../../src/codegen/validate";

const fixtures = join(import.meta.dirname, "../fixtures/ir");
const load = (file: string) => JSON.parse(readFileSync(join(fixtures, file), "utf8"));

/** A Go route without input. Only the parts read by `validate` matter. */
function go(file: string, name: string, line = 10, method: RouteIR["method"] = "GET"): RouteIR {
  return {
    runtime: "go",
    kind: "json",
    method,
    ...mapRoutePath(file),
    name,
    input: "none",
    body: false,
    source: { file, line },
    go: { request: { kind: "empty" }, response: { kind: "empty" }, errors: [] },
  };
}

/** A TS route scanned from source. `options` starts at line 4, after `export const` on line 3. */
function ts(file: string, name: string, options: string[] = [], method = "GET", builder = "defineHandler"): RouteIR {
  const { routes, diagnostics } = scanTsSource(
    file,
    [
      `import { ${builder} } from "next-go-bridge/server";`,
      ``,
      `export const ${method} = ${builder}({`,
      ...options,
      `handler: async function${builder === "defineStream" ? "*" : ""} ${name}() {},`,
      `});`,
    ].join("\n"),
  );
  expect(diagnostics).toEqual([]);
  return routes[0]!;
}

/** For apps in which every route file has an operation. */
const validate = (routes: RouteIR[]) => validateFiles(routes, [...new Set(routes.map(({ source }) => source.file))]);

const builders = ["defineHandler", "defineStream", "defineFile"];

const brief = (diagnostics: Diagnostic[]) => diagnostics.map(({ code, file, line }) => ({ code, file, line }));

function only(routes: RouteIR[]): Diagnostic {
  const diagnostics = validate(routes);
  expect(diagnostics).toHaveLength(1);
  // The result does not depend on which scanner ran first.
  expect(validate([...routes].reverse())).toEqual(diagnostics);
  return diagnostics[0]!;
}

describe("mapRoutePath", () => {
  it.each(load("route-paths.json") as ({ file: string } & ReturnType<typeof mapRoutePath>)[])(
    "maps $file",
    ({ file, ...expected }) => {
      expect(mapRoutePath(file)).toEqual(expected);
    },
  );

  it("ignores parallel route slots, like Next", () => {
    expect(mapRoutePath("app/api/@slot/users/route.ts")).toEqual({ path: "/api/users", namespace: ["users"], params: [] });
  });

  it("decodes %5F, which Next uses for folders that start with an underscore", () => {
    expect(mapRoutePath("app/api/%5Finternal/route.ts")).toMatchObject({
      path: "/api/_internal",
      namespace: ["_internal"],
    });
  });

  it("treats partly bracketed folders as static, like Next", () => {
    expect(mapRoutePath("app/api/[id].json/route.ts")).toEqual({
      path: "/api/[id].json",
      namespace: ["IdJson"],
      params: [],
    });
  });
});

describe("validate", () => {
  it("accepts every IR fixture, separately and Go merged with TS", () => {
    const scans = readdirSync(fixtures)
      .filter((file) => /\.(go|ts)\.json$/.test(file))
      .map((file) => (load(file) as { scan: ScanResult }).scan);
    expect(scans.length).toBeGreaterThan(0);
    for (const scan of scans) expect(validate(scan.routes)).toEqual([]);
    // Each runtime on its own is one valid app.
    for (const runtime of ["go", "ts"]) {
      expect(validate(scans.flatMap((scan) => scan.routes).filter((route) => route.runtime === runtime))).toEqual([]);
    }
  });

  it("accepts an app that mixes Go and TS", () => {
    expect(
      validate([
        go("app/api/post/route.go", "list"),
        go("app/api/post/route.go", "create", 20, "POST"),
        ts("app/api/post/[id]/route.ts", "getById", ["params: z.object({}),"]),
        ts("app/api/post/[id]/comments/route.ts", "list", ["params: z.object({}),"]),
        go("app/api/post/comments/route.go", "recent"),
      ]),
    ).toEqual([]);
  });

  describe("1. duplicate-operation", () => {
    it("reports the second operation and names the first", () => {
      const diagnostic = only([
        go("app/api/post/[id]/route.go", "list", 12),
        ts("app/api/post/route.ts", "list"),
      ]);
      expect(diagnostic).toEqual({
        severity: "error",
        code: "duplicate-operation",
        message: `Operation "post.list" is already defined at app/api/post/[id]/route.go:12.`,
        hint: "Rename one of the two handler functions.",
        file: "app/api/post/route.ts",
        line: 3,
      });
    });

    it("applies across route groups, methods, and at the root", () => {
      expect(brief(validate([go("app/api/(a)/x/route.go", "f"), go("app/api/(b)/x/[id]/route.go", "f", 5)]))).toEqual([
        { code: "duplicate-operation", file: "app/api/(b)/x/[id]/route.go", line: 5 },
      ]);
      expect(brief(validate([go("app/api/route.go", "f", 5), go("app/api/route.go", "f", 9, "POST")]))).toEqual([
        { code: "duplicate-operation", file: "app/api/route.go", line: 9 },
      ]);
    });
  });

  describe("2. operation-namespace-conflict", () => {
    it("reports function `list` in post/route.ts next to folder post/list/", () => {
      expect(only([ts("app/api/post/route.ts", "list"), go("app/api/post/list/route.go", "all")])).toEqual({
        severity: "error",
        code: "operation-namespace-conflict",
        message: `Operation "post.list" has the same name as the namespace of app/api/post/list/route.go.`,
        hint: `Rename the handler function "list" or the folder "list".`,
        file: "app/api/post/route.ts",
        line: 3,
      });
    });

    it("sees namespaces that only exist through deeper folders", () => {
      expect(only([ts("app/api/post/route.ts", "list"), go("app/api/post/(x)/list/[id]/items/route.go", "all")])).toMatchObject(
        { code: "operation-namespace-conflict", file: "app/api/post/route.ts", line: 3 },
      );
    });

    it("compares the camelCase name and names the original folder", () => {
      const diagnostic = only([go("app/api/route.go", "userProfile", 7), go("app/api/user-profile/route.go", "get")]);
      expect(diagnostic).toMatchObject({ code: "operation-namespace-conflict", file: "app/api/route.go", line: 7 });
      expect(diagnostic.hint).toContain(`folder "user-profile"`);
    });

    it("reports once per operation, and not for the same name elsewhere", () => {
      only([
        go("app/api/post/route.go", "list"),
        go("app/api/post/list/route.go", "a"),
        go("app/api/post/list/route.go", "b", 20, "POST"),
        go("app/api/post/list/deep/route.go", "c"),
      ]);
      expect(validate([go("app/api/post/route.go", "list"), go("app/api/list/route.go", "all")])).toEqual([]);
    });
  });

  describe("3. segment-collision", () => {
    it("reports two folders with the same camelCase name", () => {
      expect(only([go("app/api/user-profile/route.go", "get", 8), ts("app/api/userProfile/route.ts", "list")])).toEqual({
        severity: "error",
        code: "segment-collision",
        message: `Folder "userProfile" becomes "userProfile", the same name as folder "user-profile" of app/api/user-profile/route.go.`,
        hint: "Rename one of the two folders.",
        file: "app/api/userProfile/route.ts",
        line: 3,
      });
    });

    it("reports a pair of folders once, not again for its operations or subfolders", () => {
      only([
        go("app/api/user-profile/route.go", "list"),
        go("app/api/userProfile/route.go", "list"),
        go("app/api/userProfile/route.go", "create", 20, "POST"),
        go("app/api/user-profile/foo-bar/route.go", "x"),
        go("app/api/userProfile/fooBar/route.go", "x"),
      ]);
    });

    it("looks through params and groups, and only at the same level", () => {
      expect(
        brief(validate([go("app/api/a/[id]/b-c/route.go", "x"), go("app/api/(g)/a/bC/route.go", "y", 5)])),
      ).toEqual([{ code: "segment-collision", file: "app/api/a/[id]/b-c/route.go", line: 10 }]);
      expect(validate([go("app/api/a/b-c/route.go", "x"), go("app/api/d/bC/route.go", "y")])).toEqual([]);
    });
  });

  describe("4. reserved-name", () => {
    it.each(["then", "__proto__"])("reports the operation %s", (name) => {
      expect(only([ts("app/api/post/route.ts", name)])).toEqual({
        severity: "error",
        code: "reserved-name",
        message: `Operation name "${name}" is reserved.`,
        hint: "Rename the handler function.",
        file: "app/api/post/route.ts",
        line: 3,
      });
    });

    it.each([
      ["then", "app/api/post/then/route.go"],
      ["__proto__", "app/api/%5F_proto__/route.go"],
    ])("reports the namespace %s once per folder", (name, file) => {
      expect(only([go(file, "a", 6), go(file, "b", 9, "POST")])).toEqual({
        severity: "error",
        code: "reserved-name",
        message: `Folder "${name}" becomes the namespace "${name}", which is reserved.`,
        hint: "Rename the folder.",
        file,
        line: 6,
      });
    });

    it.each(["constructor", "prototype", "toString", "name", "length", "apply", "call", "bind", "safe"])(
      "allows %s",
      (name) => {
        expect(validate([ts("app/api/post/route.ts", name), go(`app/api/x/${name}/route.go`, "get")])).toEqual([]);
      },
    );
  });

  describe("5. path-param-mismatch (TS)", () => {
    it("reports dynamic segments without a params schema", () => {
      expect(only([ts("app/api/post/[id]/[...rest]/route.ts", "get")])).toEqual({
        severity: "error",
        code: "path-param-mismatch",
        message: `The route has the dynamic segments "id", "rest", but the handler has no "params" schema.`,
        hint: `Add a "params" schema with the keys "id", "rest".`,
        file: "app/api/post/[id]/[...rest]/route.ts",
        line: 3,
      });
    });

    it("reports a params schema without dynamic segments", () => {
      expect(only([ts("app/api/post/route.ts", "get", ["params: z.object({}),"])])).toEqual({
        severity: "error",
        code: "path-param-mismatch",
        message: `The handler has a "params" schema, but the route has no dynamic segments.`,
        hint: `Remove "params", or move the file into a folder such as "[id]".`,
        file: "app/api/post/route.ts",
        line: 4,
      });
    });
  });

  // 6. duplicate-input-name is not visible in TS syntax; the types of `defineHandler` reject it.

  it.each(builders)("7. reports query-with-form for %s", (builder) => {
    expect(only([ts("app/api/post/route.ts", "find", ["query: q,", "form: f,"], "POST", builder)])).toEqual({
      severity: "error",
      code: "query-with-form",
      message: `"query" and "form" cannot be used in the same operation.`,
      hint: `Move the query fields into "form", or remove "form".`,
      file: "app/api/post/route.ts",
      line: 5,
    });
  });

  describe.each(builders)("8. body-not-allowed for %s", (builder) => {
    it.each(["body", "form"])("reports %s on GET", (option) => {
      expect(only([ts("app/api/post/route.ts", "find", ["// comment", `${option}: schema,`], "GET", builder)])).toEqual({
        severity: "error",
        code: "body-not-allowed",
        message: `A GET operation cannot have "${option}".`,
        hint: `Use "query", or export the handler as POST, PUT, PATCH, or DELETE.`,
        file: "app/api/post/route.ts",
        line: 5,
      });
    });

    it("reports body together with form", () => {
      expect(only([ts("app/api/post/route.ts", "save", ["form: f,", "body: b,"], "POST", builder)])).toEqual({
        severity: "error",
        code: "body-not-allowed",
        message: `"body" and "form" cannot be used in the same operation.`,
        hint: `Move the body fields into "form", or remove "form".`,
        file: "app/api/post/route.ts",
        line: 5,
      });
    });

    it.each(["POST", "PUT", "PATCH", "DELETE"])("allows body or form on %s", (method) => {
      expect(validate([ts("app/api/a/route.ts", "save", ["body: b,"], method, builder)])).toEqual([]);
      expect(validate([ts("app/api/a/route.ts", "save", ["form: f,"], method, builder)])).toEqual([]);
    });
  });

  it("leaves 5-8 of Go routes to the Go scanner", () => {
    expect(validate([{ ...go("app/api/post/[id]/route.go", "get"), input: "form", body: true }])).toEqual([]);
  });

  it("reports every problem, ordered by file and line", () => {
    const routes = [
      ts("app/api/z/[id]/route.ts", "then"),
      go("app/api/a/route.go", "f", 30, "POST"),
      go("app/api/a/route.go", "f", 4),
    ];
    expect(brief(validate(routes))).toEqual([
      { code: "duplicate-operation", file: "app/api/a/route.go", line: 30 },
      { code: "reserved-name", file: "app/api/z/[id]/route.ts", line: 3 },
      { code: "path-param-mismatch", file: "app/api/z/[id]/route.ts", line: 3 },
    ]);
  });

  describe("13. duplicate-route", () => {
    const duplicates = (...files: string[]) => {
      const diagnostics = validateFiles([], files);
      expect(validateFiles([], files.toReversed())).toEqual(diagnostics);
      for (const { severity, code, line } of diagnostics) expect([severity, code, line]).toEqual(["error", "duplicate-route", 1]);
      return diagnostics.map(({ file, message }) => [file, message]);
    };

    it("reports route.go and route.ts in one folder once, also if their operations have the same name", () => {
      const file = "app/api/post/route.go";
      for (const name of ["list", "all"]) {
        expect(only([go(file, "list"), ts("app/api/post/route.ts", name, [], "POST")])).toEqual({
          severity: "error",
          code: "duplicate-route",
          message: `The URL /api/post already belongs to ${file}. Next.js serves only one route file for each URL.`,
          hint: "Delete one of the two files, or move it to a folder with another URL.",
          file: "app/api/post/route.ts",
          line: 1,
        });
      }
    });

    it("reports files without an operation", () => {
      expect(brief(validateFiles([ts("app/api/x/route.ts", "get")], ["app/api/x/route.go", "app/api/x/route.ts"]))).toEqual([
        { code: "duplicate-route", file: "app/api/x/route.ts", line: 1 },
      ]);
    });

    it("looks through groups, slots, and %5F, like Next", () => {
      const message = (url: string, file: string) =>
        `The URL ${url} already belongs to ${file}. Next.js serves only one route file for each URL.`;
      expect(duplicates("app/api/(a)/x/route.ts", "app/api/(b)/x/route.ts", "app/api/x/(c)/route.go")).toEqual([
        ["app/api/(b)/x/route.ts", message("/api/x", "app/api/(a)/x/route.ts")],
        ["app/api/x/(c)/route.go", message("/api/x", "app/api/(a)/x/route.ts")],
      ]);
      expect(duplicates("app/api/@s/x/route.ts", "app/api/x/route.ts")).toEqual([
        ["app/api/x/route.ts", message("/api/x", "app/api/@s/x/route.ts")],
      ]);
      expect(duplicates("src/app/api/a%5Fb/route.ts", "src/app/api/a_b/route.go")).toEqual([
        ["src/app/api/a_b/route.go", message("/api/a_b", "src/app/api/a%5Fb/route.ts")],
      ]);
    });

    it("reports dynamic folders that differ only in their name", () => {
      const message = (url: string, other: string, file: string) =>
        `The URL ${url} matches the same requests as ${other} of ${file}. Next.js serves only one route file for each URL.`;
      expect(duplicates("app/api/x/[id]/y/route.ts", "app/api/x/[slug]/y/route.go")).toEqual([
        ["app/api/x/[slug]/y/route.go", message("/api/x/[slug]/y", "/api/x/[id]/y", "app/api/x/[id]/y/route.ts")],
      ]);
      expect(duplicates("app/api/[...a]/route.ts", "app/api/[...b]/route.ts")).toHaveLength(1);
      expect(duplicates("app/api/[[...a]]/route.ts", "app/api/[[...b]]/route.ts")).toHaveLength(1);
      // `next build` accepts it, but `next dev` stops.
      expect(duplicates("app/api/x/[...a]/route.ts", "app/api/x/[[...b]]/route.ts")).toHaveLength(1);
    });

    it("allows different URLs", () => {
      expect(
        duplicates(
          "app/api/(a)/x/route.ts",
          "app/api/(b)/y/route.ts",
          "app/api/route.ts",
          "app/api/x/[id]/route.ts",
          "app/api/x/[id]/y/route.ts",
          "app/api/x/[...id]/route.ts",
          "app/api/x/id/route.ts",
          "app/api/x/%5fy/route.ts",
          "app/api/x/%5Fy/route.ts",
        ),
      ).toEqual([]);
    });

    it("still reports a name that is used twice in one of the files, or for another URL", () => {
      const routes = [
        go("app/api/post/route.go", "list"),
        go("app/api/post/route.go", "list", 20, "POST"),
        ts("app/api/post/route.ts", "list"),
        ts("app/api/post/[id]/route.ts", "list", ["params: z.object({}),"]),
      ];
      expect(brief(validate(routes))).toEqual([
        { code: "duplicate-operation", file: "app/api/post/route.go", line: 10 },
        { code: "duplicate-operation", file: "app/api/post/route.go", line: 20 },
        { code: "duplicate-route", file: "app/api/post/route.ts", line: 1 },
        // Also a problem without route.go.
        { code: "duplicate-operation", file: "app/api/post/route.ts", line: 3 },
      ]);
    });
  });
});
