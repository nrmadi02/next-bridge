import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { manifest } from "../../.next-bridge/generated/manifest.client";
import type { Job, Outcome } from "../../app/direct/cases/run";
import type { Runtime } from "../../lib/calls";
import { type Cookie, parseCookie, type Request, type Response, send } from "./http";

// Runs calls in the server, from a Server Component or a Server Action, see app/direct/cases/run.ts.

export type From = "Server Component" | "Server Action";
export type Transport = "http" | "direct";
/** `requests`: what arrived at the server because of the call, as "METHOD path". */
export type Ran = Outcome & { cookies: Cookie[]; requests: string[]; page: Response };

type Call = Extract<Job, { operation: string }>;
/** A call without the part that says how it is sent. `bytes` replaces the body that the client makes. */
export type Prepared = Omit<Call, "runtime" | "transport" | "raw"> & {
  raw?: { bytes: Buffer | null; contentType: string | undefined; chunked: boolean };
};

const root = join(import.meta.dirname, "../..");
const folder = (mode: string) => join(root, ".next", `test-cases-${mode}`);
const pagePath = "/direct/cases";

/**
 * Turns a request of cases.ts into a call of the client. The client writes the path and the query itself. It
 * also writes the body, if it is JSON as the client would write it. Any other body is sent as it is.
 */
export function prepare({ method = "GET", path, headers = {}, body, chunked = false }: Request): Prepared {
  const [pathname = "", search = ""] = path.split(/\?(.*)/s);
  const parts = pathname.split("/").slice(1).map(decodeURIComponent);
  for (const [id, op] of Object.entries(manifest.operations)) {
    if (!id.startsWith("ts.") || op.method !== method) continue;
    const params = matchPath(op.segments.slice(2), parts);
    if (!params) continue;

    const query = new URLSearchParams(search);
    if (search && op.input !== "query") throw new Error(`${id} has no query`);
    const input: Record<string, unknown> = Object.fromEntries([...new Set(query.keys())].map((name) => [name, query.getAll(name)]));
    Object.assign(input, params);
    const call = { operation: id.slice("ts.".length), kind: op.kind ?? "json", input } as const;

    const { "content-type": contentType, ...others } = headers;
    const json = op.body && !chunked && contentType === "application/json" && typeof body === "string" ? body : undefined;
    if (json !== undefined && isWrittenByClient(json)) {
      input.body = JSON.parse(json);
      return { ...call, headers };
    }
    // The client always sends a form for an operation with one, so its absence needs `raw` too.
    if (body === undefined && op.input !== "form") return { ...call, headers };
    return { ...call, headers: others, raw: { bytes: body === undefined ? null : Buffer.from(body), contentType, chunked } };
  }
  throw new Error(`No operation for ${method} ${path}`);
}

function matchPath(segments: readonly (string | { name: string; catchAll: false | "required" | "optional" })[], parts: string[]) {
  const params: Record<string, string | string[]> = {};
  let at = 0;
  for (const segment of segments) {
    if (typeof segment !== "string" && segment.catchAll) {
      const rest = parts.slice(at);
      if (rest.length === 0 && segment.catchAll === "required") return undefined;
      if (rest.length > 0) params[segment.name] = rest;
      return params;
    }
    const part = parts[at++];
    if (part === undefined) return undefined;
    if (typeof segment !== "string") params[segment.name] = part;
    else if (segment !== part) return undefined;
  }
  return at === parts.length ? params : undefined;
}

function isWrittenByClient(json: string): boolean {
  try {
    return JSON.stringify(JSON.parse(json)) === json;
  } catch {
    return false;
  }
}

export const newId = () => randomUUID();

type Options = { transport: Transport; runtime?: Runtime; id?: string; cookie?: string };

/** Runs one job. `all` stands for a whole list of calls. */
export async function run(
  server: { mode: string; url: string },
  from: From,
  job: Prepared | { all: "calls" | "files" },
  { transport, runtime = "ts", id = newId(), cookie }: Options,
): Promise<Ran> {
  const path = (name: string) => join(folder(server.mode), name);
  let sent: Job;
  if (job.all) {
    sent = { ...job, runtime, transport };
  } else {
    const { raw, ...call } = job;
    sent = { ...call, runtime, transport };
    if (raw) {
      const { bytes, ...others } = raw;
      sent.raw = { ...others, file: bytes && (await store(folder(server.mode), bytes)) };
    }
  }
  await writeFile(path(`${id}.json`), JSON.stringify(sent));

  // The client forwards this header, so the log shows which requests belong to the call.
  const headers = { "x-request-id": id, host: new URL(server.url).host, ...(cookie && { cookie }) };
  const page =
    from === "Server Component"
      ? await send(server.url, { path: `${pagePath}?id=${id}`, headers, timeout: 60_000 })
      : await send(server.url, await actionRequest(server.url, id, headers));
  if (!existsSync(path(`${id}.outcome`))) throw new Error(`${from}: no outcome, status ${page.status}: ${page.text.slice(0, 500)}`);

  const outcome: Outcome = JSON.parse(await readFile(path(`${id}.outcome`), "utf8"));
  const log = await readFile(path("requests.log"), "utf8");
  const requests = log.split("\n").filter((line) => line.startsWith(`${id} `)).map((line) => line.slice(id.length + 1));
  const own = requests.findIndex((request) => request.split(" ")[1]!.startsWith(pagePath));
  // Proves that the log works, also when the call itself made no request.
  if (own < 0) throw new Error("The request of the page is not in the log");
  requests.splice(own, 1);
  return { ...outcome, cookies: outcome.setCookie.map(parseCookie), requests, page };
}

/** Makes the caller of a job with `stop: "file"` abort. */
export const abortJob = (mode: string, id: string) => writeFile(join(folder(mode), `${id}.abort`), "");

/** Saves large bodies only once. */
async function store(folder: string, bytes: Buffer): Promise<string> {
  const name = `${createHash("sha256").update(bytes).digest("hex")}.body`;
  if (!existsSync(join(folder, name))) {
    const temporary = join(folder, `${randomUUID()}.temporary`);
    await writeFile(temporary, bytes);
    await rename(temporary, join(folder, name));
  }
  return name;
}

const actions = new Map<string, Promise<string>>();

/** What a browser without JavaScript sends for the form of the page. */
async function actionRequest(url: string, id: string, headers: Record<string, string>): Promise<Request> {
  let action = actions.get(url);
  if (!action) {
    action = send(url, { path: pagePath, timeout: 60_000 }).then(({ text }) => {
      const name = /name="(\$ACTION_ID_[0-9a-f]+)"/.exec(text)?.[1];
      if (!name) throw new Error(`There is no action in ${text.slice(0, 2000)}`);
      return name;
    });
    actions.set(url, action);
  }
  const boundary = "----demo-action";
  const fields = [[await action, ""], ["id", id]].map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  return {
    method: "POST",
    path: pagePath,
    headers: { ...headers, origin: url, "content-type": `multipart/form-data; boundary=${boundary}` },
    body: `${fields.join("")}--${boundary}--\r\n`,
    timeout: 60_000,
  };
}

/** Copies a post of data/posts.json, so a case can change it although another test does the same. */
export async function copyPost(mode: string, id: string): Promise<string> {
  const posts = join(root, `.data/test-${mode}/ts`);
  const post = JSON.parse(await readFile(join(root, "data/posts.json"), "utf8")).find((post: { id: string }) => post.id === id);
  const copy = randomUUID();
  await mkdir(posts, { recursive: true });
  const temporary = join(root, `.data/test-${mode}`, `${copy}.temporary`);
  await writeFile(temporary, JSON.stringify({ ...post, id: copy }));
  await rename(temporary, join(posts, `${copy}.json`));
  return copy;
}
