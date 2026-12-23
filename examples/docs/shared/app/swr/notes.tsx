"use client";

import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import useSWRMutation from "swr/mutation";
import { api } from "@/lib/api.client";

export function Notes() {
  const [search, setSearch] = useState("");
  const [text, setText] = useState("");

  const notes = useSWR(...api.notes.list.swr({ search: search || undefined }), {
    revalidateOnMount: false, // the first list was prefetched
  });

  const { mutate } = useSWRConfig();
  const [list] = api.notes.list.queryKey();
  // The first item of a key is the name of the call, so this matches the lists of all searches.
  const reload = () => mutate((key) => Array.isArray(key) && key[0] === list);
  const creation = useSWRMutation(
    "create a note",
    (_key, { arg }: { arg: string }) => api.notes.create({ body: { text: arg } }),
    { onSuccess: reload, throwOnError: false },
  );
  const removal = useSWRMutation("delete a note", (_key, { arg }: { arg: string }) => api.notes.remove(arg), {
    onSuccess: reload,
    throwOnError: false,
  });

  return (
    <section>
      <input aria-label="Search" value={search} onChange={(event) => setSearch(event.target.value)} />
      {notes.error && <p>The notes could not be loaded</p>}
      <ul>
        {notes.data?.items.map((note) => (
          <li key={note.id}>
            {note.text} <button onClick={() => removal.trigger(note.id)}>Delete</button>
          </li>
        ))}
      </ul>
      <input aria-label="Text" value={text} onChange={(event) => setText(event.target.value)} />
      <button onClick={() => creation.trigger(text)}>Add</button>
      {creation.error && <p>{messageOf(creation.error)}</p>}
    </section>
  );
}

function messageOf(error: unknown) {
  if (api.notes.create.isError(error, "VALIDATION_ERROR")) return "Write 1 to 200 characters";
  if (api.notes.create.isError(error, "UNAUTHORIZED")) return "Log in first";
  return "The note was not saved";
}
