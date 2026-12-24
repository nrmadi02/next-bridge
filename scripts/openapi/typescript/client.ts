// Calls the demo with types that openapi-typescript made. See clients.mjs.
import assert from "node:assert/strict";
import createClient from "openapi-fetch";
import type { paths } from "./schema";

const UNKNOWN = "99999999-9999-4999-8999-999999999999";

for (const baseUrl of process.argv.slice(2)) {
  const api = createClient<paths>({ baseUrl });
  // Spelled out for each language, because the paths are literal types.
  await check("go", {
    create: (body) => api.POST("/api/go/posts", { body }),
    update: (id, body) => api.PATCH("/api/go/posts/{id}", { params: { path: { id } }, body }),
    list: (query) => api.GET("/api/go/posts", { params: { query } }),
    remove: (id) => api.DELETE("/api/go/posts/{id}", { params: { path: { id } } }),
    upload: (body) => api.POST("/api/go/lab/upload", { body, bodySerializer }),
  });
  await check("ts", {
    create: (body) => api.POST("/api/ts/posts", { body }),
    update: (id, body) => api.PATCH("/api/ts/posts/{id}", { params: { path: { id } }, body }),
    list: (query) => api.GET("/api/ts/posts", { params: { query } }),
    remove: (id) => api.DELETE("/api/ts/posts/{id}", { params: { path: { id } } }),
    upload: (body) => api.POST("/api/ts/lab/upload", { body, bodySerializer }),
  });

  async function check(runtime: string, posts: Calls) {
    const tag = `client-${crypto.randomUUID()}`;
    const created = await posts.create({ title: "Generated ✓", status: "draft", tags: [tag, "a&b=c"], note: null });
    assert.equal(created.response.status, 201);
    assert(created.data);
    const { id, version } = created.data;
    assert.equal(version, 1);

    const updated = await posts.update(id, { title: "Changed", version });
    assert.equal(updated.data?.title, "Changed");
    assert(updated.data.editedAt);

    // Both tags have to match, so the server got both.
    const list = await posts.list({ tags: [tag, "a&b=c"], status: "draft", limit: 5 });
    assert.deepEqual(list.data?.items.map((post) => post.id), [id]);
    assert.equal((await posts.list({ tags: [tag, "other"] })).data?.total, 0);

    const conflict = await posts.update(id, { title: "Changed", version });
    assert.equal(conflict.response.status, 409);
    // The code tells the compiler which data there is.
    assert(conflict.error?.code === "VERSION_CONFLICT");
    const current: number = conflict.error.data.current;
    assert.equal(current, 2);

    const invalid = await posts.create({ title: "x", status: "draft", tags: [] });
    assert(invalid.error?.code === "VALIDATION_ERROR");
    assert.deepEqual(invalid.error.data.issues.map((issue) => issue.path), ["body.title"]);

    const content = "content ✓";
    const uploaded = await posts.upload({
      title: "Upload",
      count: 3,
      flag: true,
      tags: ["b", "a"],
      // openapi-typescript describes a file as a string.
      file: new File([content], "Größe.txt", { type: "text/plain" }) as unknown as string,
      photos: ["1", "2"].map((name) => new File([name], name) as unknown as string),
    });
    assert(uploaded.data, JSON.stringify(uploaded.error));
    const { file, photos, ...others } = uploaded.data;
    assert.deepEqual(others, { title: "Upload", note: null, count: 3, flag: true, tags: ["b", "a"], extra: null });
    assert.deepEqual([file.filename, file.contentType, file.size], ["Größe.txt", "text/plain", Buffer.byteLength(content)]);
    assert.deepEqual(photos.map(({ filename }) => filename), ["1", "2"]);

    const removed = await posts.remove(id);
    assert.equal(removed.response.status, 204);
    assert.equal((await posts.remove(UNKNOWN)).error?.code, "NOT_FOUND");
    console.log(`openapi-typescript: ${baseUrl}, ${runtime}: passed`);
  }
}

type Body<Path extends keyof paths, Method extends "post" | "patch"> = paths[Path][Method] extends { requestBody: { content: infer Content } }
  ? Content[keyof Content]
  : never;
type Query = NonNullable<paths["/api/ts/posts"]["get"]["parameters"]["query"]>;
type Result<Data> = Promise<{ data?: Data; error?: ApiError; response: Response }>;
type ApiError = paths["/api/ts/posts/{id}"]["patch"]["responses"]["default"]["content"]["application/json"];
type Post = paths["/api/ts/posts"]["post"]["responses"]["2XX"]["content"]["application/json"];
type Page = paths["/api/ts/posts"]["get"]["responses"]["2XX"]["content"]["application/json"];
type Uploaded = paths["/api/ts/lab/upload"]["post"]["responses"]["2XX"]["content"]["application/json"];

/** The same types have to fit the calls of both languages. */
type Calls = {
  create(body: Body<"/api/ts/posts", "post">): Result<Post>;
  update(id: string, body: Body<"/api/ts/posts/{id}", "patch">): Result<Post>;
  list(query: Query): Result<Page>;
  remove(id: string): Result<never>;
  upload(body: Body<"/api/ts/lab/upload", "post">): Result<Uploaded>;
};

/** A list is a name that is repeated. */
function bodySerializer(body: object): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(body)) {
    for (const item of [value].flat()) form.append(name, item instanceof File ? item : String(item));
  }
  return form;
}
