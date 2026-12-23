import { api } from "@/lib/api.client";

export async function check(title: string) {
  // #region validate
  const result = await api.posts.update.validate({ id: "42", body: { title } });
  const issues = result.ok ? [] : result.error.data.issues;
  const titleError = issues.find((issue) => issue.path === "body.title")?.message;
  // #endregion
  return titleError === undefined ? "valid" : "invalid";
}

export async function issuesOfEvent() {
  const result = await api.events.create.validate({ body: { startsOn: "2026-12-22", endsOn: "2026-12-21" } });
  return result.ok ? [] : result.error.data.issues.map((issue) => issue.path);
}
