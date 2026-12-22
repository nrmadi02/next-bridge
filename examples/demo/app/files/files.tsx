"use client";

import { type FormEvent, useState } from "react";
import { api } from "@/lib/api.client";
import type { Runtime } from "@/lib/calls";
import { type FileInfo, sha256 } from "@/lib/files";

const NAME = "Größe ✓ \"1\".bin";

export function Files({ runtime }: { runtime: Runtime }) {
  const { upload, download } = api[runtime].lab;
  const [uploaded, setUploaded] = useState<FileInfo[]>([]);
  const [status, setStatus] = useState("ready");

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const [file, ...photos] = new FormData(event.currentTarget).getAll("files") as File[];
    setStatus("sending");
    const result = await upload.send.safe({ title: "From a form", tags: [], file: file!, photos });
    if (result.ok) setUploaded([result.data.file, ...result.data.photos]);
    setStatus(result.ok ? "sent" : result.error.code);
  }

  async function receive(kind: string) {
    setStatus("receiving");
    const result = await download.open.safe({ kind, size: 1_000_000, name: NAME });
    if (!result.ok) return setStatus(result.error.code);
    const { blob, filename } = result.data;
    setStatus(`${filename}: ${blob.size} bytes, ${await sha256(blob)}`);
  }

  return (
    <section data-testid={runtime}>
      <h2>{runtime}</h2>
      <form onSubmit={send}>
        <input type="file" name="files" aria-label="Files" multiple />
        <button>Upload</button>
      </form>
      <ul>
        {uploaded.map(({ filename, contentType, size, sha256 }, index) => (
          <li key={index}>{`${filename} (${contentType}): ${size} bytes, ${sha256}`}</li>
        ))}
      </ul>
      <button onClick={() => receive("whole")}>Download</button>
      <button onClick={() => receive("error")}>Download that fails</button>
      <a href={download.open.url({ kind: "whole", size: 1_000_000, name: NAME })} download>Link</a>
      <a href={download.open.url({ kind: "error", size: 1_000_000, name: NAME })} download>Link that fails</a>
      <p data-testid="status">{status}</p>
    </section>
  );
}
