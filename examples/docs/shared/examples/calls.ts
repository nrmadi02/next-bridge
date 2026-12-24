import { api } from "@/lib/api.client";
import { api as renewingApi } from "@/lib/api.renew";

export async function input() {
  // #region input
  // Path and query parameters are at the top level.
  await api.posts.getById({ id: "42" });
  await api.posts.list({ tags: ["go", "web"], limit: 10 });

  // A JSON body is in `body`.
  await api.posts.update({ id: "42", body: { title: "New title" } });

  // A catch-all segment is an array.
  await api.files.read({ path: ["reports", "2026", "summary"] });

  // Without input
  await api.health.ping();
  // #endregion
  return (await api.files.read({ path: ["a/b", "c d"] })).segments;
}

export async function shortForm() {
  // #region short
  await api.posts.getById("42"); // the same as getById({ id: "42" })
  // #endregion
  return api.posts.getById("42");
}

export async function options() {
  // #region options
  const controller = new AbortController();

  await api.posts.getById("42", {
    signal: controller.signal,
    headers: { "X-Request-Id": crypto.randomUUID() },
  });

  await api.health.ping(undefined, { signal: controller.signal });
  // #endregion
  controller.abort();
  return api.health.ping
    .safe(undefined, { signal: controller.signal })
    .then(() => "no error", (error: Error) => error.name);
}

export async function safe() {
  // #region safe
  const result = await api.posts.getById.safe("42");
  if (result.ok) console.log(result.data.title);
  else console.log(result.error.code, result.error.status);
  // #endregion
  return result.ok;
}

export async function withMeta() {
  // #region meta
  const { data, status, headers } = await api.posts.create.withMeta({
    body: { title: "Hello", status: "draft", tags: [] },
  });
  console.log(data.id, status, headers.get("location"));
  // #endregion
  // The union of an enum, also in the result.
  const postStatus: "draft" | "published" = data.status;
  // @ts-expect-error not one of the values
  void (() => api.posts.create({ body: { title: "Hello", status: "deleted", tags: [] } }));
  return { status, location: headers.get("location"), postStatus, note: data.note, createdAt: typeof data.createdAt };
}

export function url() {
  // #region url
  const url = api.posts.list.url({ tags: ["go", "web"], limit: 10 });
  // "/api/posts?tags=go&tags=web&limit=10"
  // #endregion
  return url;
}

/** Without a login, so the first request gets a 401. */
export async function renew() {
  return (await renewingApi.notes.create({ body: { text: "sent twice" } })).text;
}
