import type { CallOptions, Client, Result } from "next-go-bridge/client";
import type { Api } from "../.next-bridge/generated/types";
import { generate, sha256 } from "./files";

export const runtimes = ["go", "ts"] as const;
export type Runtime = (typeof runtimes)[number];

/**
 * The operations of one runtime. `runCalls` is written against the Go types and is also called with
 * the TypeScript operations and with the server client, so `tsc` checks that they can be swapped.
 */
export type Operations = Client<Api["go"], CallOptions>;

export type Outcome = { call: string; result: unknown };

const SEEDED = "11111111-1111-4111-8111-111111111111";
const LOCKED = "44444444-4444-4444-8444-444444444444";
const UNKNOWN = "99999999-9999-4999-8999-999999999999";

/** Calls every kind of operation. The outcomes have no IDs or times, so they are always the same. */
export async function runCalls(api: Operations): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  const add = (call: string, result: unknown) => outcomes.push({ call, result });

  const page = await api.posts.list({ status: "published", tags: ["shared"], limit: 1 });
  add("list", { titles: page.items.map((post) => post.title), total: page.total });

  const seeded = await api.posts.getById(SEEDED);
  add("getById with the short form", { title: seeded.title, note: seeded.note, tags: seeded.tags });

  const created = await api.posts.create.withMeta({
    body: { title: "Created by a call", status: "draft", tags: ["call"] },
  });
  const { id, version, note } = created.data;
  add("create.withMeta", { status: created.status, sameId: created.headers.get("x-post-id") === id, version, note });

  const updated = await api.posts.update({ id, body: { title: "Changed ✓", note: "a note", version } });
  add("update", { title: updated.title, note: updated.note, version: updated.version, edited: !!updated.editedAt });

  const conflict = await api.posts.update.safe({ id, body: { title: "Too late", version } });
  // The type of `data` follows from the code.
  const current = !conflict.ok && conflict.error.code === "VERSION_CONFLICT" ? conflict.error.data.current : undefined;
  add("update with an old version", { ...summary(conflict), current });

  add("update of a locked post", summary(await api.posts.update.safe({ id: LOCKED, body: { title: "Nope", version: 7 } })));
  add("remove", { data: (await api.posts.remove(id)) ?? "nothing" });
  add("remove again", summary(await api.posts.remove.safe({ id })));

  try {
    await api.posts.getById(UNKNOWN);
    add("isError", "no error");
  } catch (error) {
    add("isError", api.posts.getById.isError(error, "NOT_FOUND"));
  }

  const invalid = await api.posts.create.safe({ body: { title: "x", status: "draft", tags: ["ok", ""] } });
  add("create with invalid input", summary(invalid));

  add("catch-all", await api.files.read({ path: ["a/b", "c d", "é%"] }));
  add("empty optional catch-all", await api.docs.show());
  add("error with data", summary(await api.lab.errors.fail.safe("domain-with-data")));
  add("error without data", summary(await api.lab.errors.fail.safe("domain-without-data")));
  add("query", await api.lab.query.search({ q: "a&b=c +", page: 2, strict: false, tags: [], labels: ["x", "y"] }));

  const words: string[] = [];
  for await (const { text } of api.chat.send.stream({ body: { prompt: "a stream of words" } })) words.push(text);
  add("stream", words);

  for await (const { index, text } of api.chat.send.stream({ body: { prompt: "never mind the rest" } })) {
    if (index < 1) continue;
    add("stream, left early", { index, text });
    break;
  }

  // The first one fails before the response has started, the second one in the middle of it.
  for (const prompt of ["secret", "this is secret stuff"]) {
    const received: string[] = [];
    try {
      for await (const { text } of api.chat.send.stream({ body: { prompt } })) received.push(text);
      add("stream with an error", "no error");
    } catch (error) {
      if (!api.chat.send.isError(error, "CONTENT_FILTERED")) throw error;
      add("stream with an error", { received, status: error.status, message: error.message, word: error.data.word });
    }
  }

  const content = generate(200_000);
  const file = new File([content], "Größe ✓.bin", { type: "application/x-demo" });
  const uploaded = await api.lab.upload.send({ title: "files", tags: ["a", "b"], file, photos: [new Blob(["x"]), file] });
  add("upload", { tags: uploaded.tags, file: uploaded.file, photos: uploaded.photos.map(({ filename }) => filename) });
  const incomplete = await api.lab.upload.send.safe({ title: "", tags: [], file });
  add("upload with invalid input", summary(incomplete));

  const { blob, filename, contentType } = await api.lab.download.open({ kind: "whole", size: 200_000, name: file.name });
  add("download", { filename, contentType, sameContent: (await sha256(blob)) === uploaded.file.sha256 });
  add("download with an error", summary(await api.lab.download.open.safe("domain")));
  // The connection breaks in the middle of the file.
  add("download that fails", summary(await api.lab.download.open.safe({ kind: "error", size: 200_000 })));
  return outcomes;
}

/** Sends and receives files whose names, types, and contents are easy to get wrong. */
export async function exchangeFiles({ lab }: Operations): Promise<Outcome[]> {
  const content = generate(1_500_000);
  const uploaded = await lab.upload.send({
    title: "client",
    count: 2,
    flag: false,
    tags: ["b", "a"],
    file: new File([content], 'Größe "1".bin', { type: "application/x-demo" }),
    photos: [new Blob(["x"]), new File([], "empty.txt")],
  });
  const name = '../Größe "1"\r\n.txt';
  const { blob, ...named } = await lab.download.open({ kind: "whole", size: 1_500_000, name, type: "text/plain" });
  const unnamed = await lab.download.open("whole");
  return [
    { call: "upload", result: uploaded },
    { call: "download with a name", result: { ...named, size: blob.size, sha256: await sha256(blob) } },
    { call: "empty download without a name", result: { ...unnamed, blob: unnamed.blob.size } },
    { call: "download with an error", result: summary(await lab.download.open.safe({ kind: "domain" })) },
  ];
}

function summary(result: Result<unknown, { code: string; status: number | undefined; data: unknown }>): object {
  if (result.ok) return { data: result.data };
  const { code, status, data } = result.error;
  // The text of an issue may differ between the runtimes, its path may not.
  if (code === "VALIDATION_ERROR") {
    return { code, status, paths: (data as { issues: { path: string }[] }).issues.map(({ path }) => path) };
  }
  return { code, status, data };
}
