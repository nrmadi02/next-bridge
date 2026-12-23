"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { api } from "@/lib/api.client";
import type { Runtime } from "@/lib/calls";

export function Posts({ runtime }: { runtime: Runtime }) {
  const { list, create } = api[runtime].posts;
  const [title, setTitle] = useState("");
  const [selected, setSelected] = useState<string>();
  const queryClient = useQueryClient();
  const posts = useQuery(list.queryOptions());
  const creation = useMutation({
    ...create.mutationOptions(),
    // The key without input matches the lists for all inputs.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: list.queryKey() }),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    creation.mutate({ body: { title, status: "draft", tags: [] } });
  }

  return (
    <section data-testid={runtime}>
      <h2>{runtime}</h2>
      <form onSubmit={submit}>
        <input aria-label="Title" value={title} onChange={(event) => setTitle(event.target.value)} />
        <button disabled={creation.isPending}>Create</button>
      </form>
      <p data-testid="status">{creation.error ? creation.error.message : creation.status}</p>
      {posts.error && <p>{posts.error.message}</p>}
      <ul>
        {posts.data?.items.map((post) => (
          <li key={post.id}>
            <button onClick={() => setSelected(post.id)}>{post.title}</button>
          </li>
        ))}
      </ul>
      {selected && (
        <>
          <button onClick={() => setSelected(undefined)}>Close</button>
          <Detail key={selected} runtime={runtime} id={selected} />
        </>
      )}
    </section>
  );
}

/** Closing it while it loads aborts the request, because `queryOptions` passes on the signal of React Query. */
function Detail({ runtime, id }: { runtime: Runtime; id: string }) {
  const post = useQuery(api[runtime].posts.getById.queryOptions(id));
  if (post.error) return <p data-testid="detail">{post.error.message}</p>;
  if (!post.data) return <p data-testid="detail">Loading</p>;
  return <p data-testid="detail">{`${post.data.title}, ${post.data.status}, version ${post.data.version}`}</p>;
}
