"use client";

import { type FormEvent, useState } from "react";
import { api } from "@/lib/api.client";

export function UploadForm() {
  const [id, setId] = useState<string>();
  const [error, setError] = useState("");

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = new FormData(event.currentTarget).get("file") as File;
    const result = await api.documents.upload.safe({ title: "Contract", file });
    setId(result.ok ? result.data.id : undefined);
    setError(result.ok ? "" : result.error.code);
  }

  return (
    <form onSubmit={send}>
      <input type="file" name="file" aria-label="File" required />
      <button>Upload</button>
      {error && <p>{error}</p>}
      {id && (
        <a href={api.documents.download.url(id)} download>
          Download
        </a>
      )}
    </form>
  );
}
