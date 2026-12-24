import type { Outcome } from "../../lib/calls";
import { generate } from "../../lib/files";
import { checksum, form, formOfSize, type Request } from "./http";

// Cases that are not a whole request and response. They run over HTTP, and in transport.test.ts from the server client.

const JSON_TYPE = { "content-type": "application/json" };
const MEGABYTE = 1024 * 1024;

/** Requests whose body the server does not read to its end. Without a `body`, it is `UNREAD`. */
export const unreadBodies: { name: string; request: Request; status: number }[] = [
  { name: "PAYLOAD_TOO_LARGE", request: { method: "POST", path: "/lab/limit", headers: JSON_TYPE }, status: 413 },
  { name: "CROSS_ORIGIN_REQUEST", request: { method: "POST", path: "/lab/echo", headers: { ...JSON_TYPE, "sec-fetch-site": "cross-site" } }, status: 403 },
  { name: "an operation without a body", request: { method: "DELETE", path: "/lab/reply" }, status: 204 },
  { name: "a form that is too large", request: formOfSize("/lab/upload", 10 * MEGABYTE + 1), status: 413 },
  { name: "a form that is too large, chunked", request: formOfSize("/lab/upload/success", 6 * MEGABYTE, true), status: 413 },
  { name: "a form with a wrong content type", request: { ...formOfSize("/lab/upload", MEGABYTE), headers: JSON_TYPE }, status: 415 },
  { name: "a form that is cut off by proxy.ts", request: formOfSize("/lab/big/proxied", 12 * MEGABYTE), status: 400 },
  { name: "a form that is not valid", request: form("/lab/upload", [], () => Buffer.alloc(MEGABYTE)), status: 400 },
  ...[false, true].map((chunked) => ({
    name: `a form of 20 MB that a guard rejects${chunked ? ", chunked" : ""}`,
    request: { ...formOfSize("/lab/guard", 20 * MEGABYTE, chunked), method: "PUT" },
    status: 401,
  })),
];
export const UNREAD = Buffer.alloc(MEGABYTE + 1, " ");

/** Next.js compresses text if the client accepts it. The first size fails right after the first chunk. */
export const brokenDownloads = [
  { kind: "error", type: "application/octet-stream", size: 1000 },
  { kind: "error", type: "application/octet-stream", size: 5_000_000 },
  { kind: "error", type: "text/plain", size: 1000 },
  { kind: "error", type: "text/plain", size: 5_000_000 },
  { kind: "panic", type: "text/plain", size: 100_000 },
];

export const stoppedFiles = [
  { what: "a file that is sending", size: 2 ** 31 - 1 },
  { what: "a silent file", size: 1000 },
];

export const stoppedStreams = [
  { what: "a stream that is sending", query: "every=20" },
  { what: "a silent stream", query: "limit=2" },
];

/** What `exchangeFiles` returns. */
export const exchangedFiles: Outcome[] = [
  {
    call: "upload",
    result: {
      title: "client",
      note: null,
      count: 2,
      flag: false,
      tags: ["b", "a"],
      file: { filename: 'Größe "1".bin', contentType: "application/x-demo", ...checksum(generate(1_500_000)) },
      extra: null,
      photos: [
        // `FormData` gives a Blob this name, and files without a type this type.
        { filename: "blob", contentType: "application/octet-stream", ...checksum(Buffer.from("x")) },
        { filename: "empty.txt", contentType: "application/octet-stream", ...checksum(Buffer.from("")) },
      ],
    },
  },
  {
    call: "download with a name",
    result: { filename: '../Größe "1"\r\n.txt', contentType: "text/plain", ...checksum(generate(1_500_000)) },
  },
  { call: "empty download without a name", result: { filename: undefined, contentType: "application/octet-stream", blob: 0 } },
  { call: "download with an error", result: { code: "OUT_OF_STOCK", status: 409, data: { available: 2 } } },
];
