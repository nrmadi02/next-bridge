"use client";

import { type FormEvent, useState } from "react";
import useSWR from "swr";
import useSWRMutation from "swr/mutation";
import { api } from "@/lib/api.client";
import type { Runtime } from "@/lib/calls";

export function Posts({ runtime }: { runtime: Runtime }) {
  const { list, create } = api[runtime].posts;
  const [title, setTitle] = useState("");
  const [selected, setSelected] = useState<string>();
  // Without the option, the browser would load the prefetched data again right away.
  const posts = useSWR(...list.swr(), { revalidateIfStale: false });
  // With the key of the list, SWR loads the list again after the call.
  const creation = useSWRMutation(list.queryKey(), (_key, { arg }: { arg: string }) =>
    create({ body: { title: arg, status: "draft", tags: [] } }),
  );

  function submit(event: FormEvent) {
    event.preventDefault();
    // `creation.error` has the error too.
    creation.trigger(title).catch(() => {});
  }

  return (
    <section data-testid={runtime}>
      <h2>{runtime}</h2>
      <form onSubmit={submit}>
        <input aria-label="Title" value={title} onChange={(event) => setTitle(event.target.value)} />
        <button disabled={creation.isMutating}>Create</button>
      </form>
      <p data-testid="status">{creation.error ? creation.error.message : creation.data ? "success" : "idle"}</p>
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

function Detail({ runtime, id }: { runtime: Runtime; id: string }) {
  const post = useSWR(...api[runtime].posts.getById.swr(id));
  if (post.error) return <p data-testid="detail">{post.error.message}</p>;
  if (!post.data) return <p data-testid="detail">Loading</p>;
  return <p data-testid="detail">{`${post.data.title}, ${post.data.status}, version ${post.data.version}`}</p>;
}
