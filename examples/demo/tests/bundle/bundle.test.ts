import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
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

// `lib/api.direct.ts` imports the generated table of `route.ts` files.
const HANDLER = "the route file of the posts in TypeScript";

/** All JavaScript that Next.js loads for a page in the server, also what it only loads later. */
async function codeOf(page: string): Promise<string> {
  const file = join(demo, ".next/test-prod/server/app", page, "page.js");
  const { files } = JSON.parse(await readFile(`${file}.nft.json`, "utf8")) as { files: string[] };
  const scripts = files.map((name) => join(dirname(file), name)).filter((name) => name.includes("/.next/") && name.endsWith(".js"));
  return (await Promise.all([file, ...scripts].map((name) => readFile(name, "utf8")))).join("\n");
}

test.each(["rsc", "rsc/ticks", "actions", "client", "lab"])("the page /%s without direct calls has no handler", async (page) => {
  expect(await codeOf(page)).not.toContain(HANDLER);
});

test("a page without direct calls has the server client", async () => {
  // So the test above does look at the right files.
  expect(await codeOf("rsc")).toContain("NEXT_BRIDGE_URL");
});

test.each(["direct", "direct/cases"])("the page /%s with direct calls has the handlers, but the browser does not", async (page) => {
  expect(await codeOf(page)).toContain(HANDLER);
  expect(browser).not.toContain(HANDLER);
});
