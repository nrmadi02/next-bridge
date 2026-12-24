import { api } from "@/lib/api.client";

export async function check(title: string) {
  // #region validate
  const result = await api.posts.update.validate({ id: "42", body: { title } });
  const issues = result.ok ? [] : result.error.data.issues;
  const titleError = issues.find((issue) => issue.path === "body.title")?.message;
  // #endregion
  return titleError === undefined ? "valid" : "invalid";
}

/** An empty number input has the value NaN. The browser sends it as null in a body, and cannot send it in a query. */
export function emptyNumbers() {
  const body = { name: "Lamp", code: "P-1", price: NaN, stock: NaN, status: "draft", tags: [] };
  const results = [
    api.products.create.schema()["~standard"].validate({ body }),
    api.posts.list.schema()["~standard"].validate({ limit: NaN }),
  ];
  return results.map((result) => ("issues" in result ? result.issues?.map((issue) => issue.path) : "no issues"));
}

export async function issuesOfEvent() {
  const result = await api.events.create.validate({ body: { startsOn: "2026-12-22", endsOn: "2026-12-21" } });
  return result.ok ? [] : result.error.data.issues.map((issue) => issue.path);
}
