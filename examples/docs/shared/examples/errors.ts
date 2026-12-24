import { api } from "@/lib/api.client";

export async function safe(id: string, title: string) {
  // #region safe
  const result = await api.posts.update.safe({ id, body: { title } });

  if (result.ok) {
    return `Saved: ${result.data.title}`;
  }
  switch (result.error.code) {
    case "POST_LOCKED":
      return `Locked by ${result.error.data.lockedBy}`;
    case "VALIDATION_ERROR":
      return result.error.data.issues.map((issue) => issue.path).join(", "); // "body.title"
    default:
      return result.error.message;
  }
  // #endregion
}

export async function caught(id: string) {
  // #region caught
  try {
    await api.posts.update({ id, body: { title: "New title" } });
  } catch (error) {
    if (!api.posts.update.isError(error, "POST_LOCKED")) throw error;
    return error.data.lockedBy;
  }
  // #endregion
}

export async function anyCode(id: string, title: string) {
  // #region any-code
  try {
    const post = await api.posts.update({ id, body: { title } });
    return `Saved: ${post.title}`;
  } catch (error) {
    if (!api.posts.update.isError(error)) throw error; // not from this call
    switch (error.code) {
      case "POST_LOCKED":
        return `Locked by ${error.data.lockedBy}`;
      case "UNAUTHORIZED":
        return "Log in first";
      default:
        return "The post was not saved";
    }
  }
  // #endregion
}

/** Whether an error of `update` is one of `getById` too: without a code, and with one. */
export async function otherOperation() {
  const result = await api.posts.update.safe({ id: "1", body: { title: "New title" } });
  if (result.ok) return "no error";
  const { getById, update } = api.posts;
  const { error } = result;
  return [error.operation, update.isError(error), getById.isError(error), update.isError(error, "POST_LOCKED")];
}

export async function dates(startsOn: string, endsOn: string) {
  const result = await api.events.create.safe({ body: { startsOn, endsOn } });
  return result.ok || result.error.code !== "VALIDATION_ERROR" ? "no issues" : result.error.data.issues;
}

export async function withoutData() {
  const result = await api.reports.create.safe({ body: { name: "busy" } });
  return result.ok || [result.error.code, result.error.status, result.error.data ?? "no data"];
}
