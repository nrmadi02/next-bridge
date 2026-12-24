"use client";

import type { InferError, InferInput, InferOutput } from "next-go-bridge/client";
import { useState } from "react";
import { api } from "@/lib/api.client";

type Post = InferOutput<typeof api.posts.getById>;
type Changes = InferInput<typeof api.posts.update>["body"];
type UpdateError = InferError<typeof api.posts.update>;

export function PostEditor({ post }: { post: Post }) {
  const [changes, setChanges] = useState<Changes>({ title: post.title });
  const [error, setError] = useState<UpdateError>();

  async function save() {
    const result = await api.posts.update.safe({ id: post.id, body: changes });
    setError(result.ok ? undefined : result.error);
  }

  return (
    <section>
      <input aria-label="Title" value={changes.title} onChange={(event) => setChanges({ title: event.target.value })} />
      <button onClick={save}>Save</button>
      {error && <p>{messageOf(error)}</p>}
    </section>
  );
}

function messageOf(error: UpdateError) {
  return error.code === "POST_LOCKED" ? `Locked by ${error.data.lockedBy}` : "The post was not saved";
}
