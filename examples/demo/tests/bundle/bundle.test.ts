import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";

// Looks into the production build that scripts/test.mjs has made.

const demo = join(import.meta.dirname, "../..");
let browser: string;
let server: string;

/** All JavaScript in a folder. */
async function scripts(folder: string): Promise<string> {
  const root = join(demo, ".next/test-prod", folder);
  const names = (await readdir(root, { recursive: true })).filter((name) => name.endsWith(".js"));
  return (await Promise.all(names.map((name) => readFile(join(root, name), "utf8")))).join("\n");
}

beforeAll(async () => {
  [browser, server] = await Promise.all([scripts("static"), scripts("server")]);
});

test.each([
  { what: "a handler", file: "app/api/ts/posts/route.ts", text: "the route file of the posts in TypeScript" },
  { what: "an error of a handler", file: "app/api/ts/posts/[id]/route.ts", text: "The post is locked" },
  { what: "a file that only a handler imports", file: "lib/posts.ts", text: "There is no post " },
])("the browser does not get the code of $what", async ({ file, text }) => {
  expect(await readFile(join(demo, file), "utf8")).toContain(text);
  expect(server).toContain(text);
  expect(browser).not.toContain(text);
});

test("the browser gets the schemas that a route imports", async () => {
  const text = "a post has at most 5 tags";
  expect(await readFile(join(demo, "app/api/ts/posts/schema.ts"), "utf8")).toContain(text);
  expect(browser).toContain(text);
});

test("the browser gets the rules of Go, but no names from Go", async () => {
  const source = await readFile(join(demo, "app/api/go/posts/route.go"), "utf8");
  // From the generated validators, not from a schema in TypeScript.
  expect(browser).toMatch(/runtime:\s*"go"/);
  expect(browser).toContain("go.posts.create");
  for (const name of ["CreateReq", "ListReq", "example.com/demo", "internal/posts", "posts.Status"]) {
    expect(source).toContain(name);
    expect(browser).not.toContain(name);
  }
  expect(browser).not.toContain("route.go");
});
