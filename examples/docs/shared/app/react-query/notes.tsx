"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api.client";

export function Notes() {
  const [search, setSearch] = useState("");
  const [text, setText] = useState("");

  const notes = useQuery(api.notes.list.queryOptions({ search: search || undefined }));

  const queryClient = useQueryClient();
  // The key without input matches the lists of all searches.
  const reload = () => queryClient.invalidateQueries({ queryKey: api.notes.list.queryKey() });
  const creation = useMutation({ ...api.notes.create.mutationOptions(), onSuccess: reload });
  const removal = useMutation({ ...api.notes.remove.mutationOptions(), onSuccess: reload });

  return (
    <section>
      <input aria-label="Search" value={search} onChange={(event) => setSearch(event.target.value)} />
      {notes.error && <p>The notes could not be loaded</p>}
      <ul>
        {notes.data?.items.map((note) => (
          <li key={note.id}>
            {note.text} <button onClick={() => removal.mutate(note.id)}>Delete</button>
          </li>
        ))}
      </ul>
      <input aria-label="Text" value={text} onChange={(event) => setText(event.target.value)} />
      <button onClick={() => creation.mutate({ body: { text } })}>Add</button>
      {creation.error && <p>{messageOf(creation.error)}</p>}
    </section>
  );
}

function messageOf(error: Error) {
  if (api.notes.create.isError(error, "VALIDATION_ERROR")) return "Write 1 to 200 characters";
  if (api.notes.create.isError(error, "UNAUTHORIZED")) return "Log in first";
  return "The note was not saved";
}
