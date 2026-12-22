import { api } from "@/lib/api.client";

export async function typedCall() {
  // #region call
  const post = await api.posts.getById("42");
  //    ^? { id: string; title: string }
  // #endregion
  return post;
}
