import type { OpMeta } from "../codegen/ir";
import type { Sent } from "./client";
import { invalidResponse, parseResponse } from "./response";
import type { FileDownload } from "./types";

/** Reads the response of a file operation. */
export async function readFile(op: OpMeta, { response, text, blob }: Sent): Promise<FileDownload> {
  // Without this header it could be the login page of a proxy.
  const disposition = parseDisposition(response.headers.get("content-disposition"));
  if (!response.ok || response.status === 204 || !disposition) {
    const body = await text();
    if (!response.ok) parseResponse(op, response, body);
    throw invalidResponse(op, response, body, "a response that is not a file");
  }
  return {
    blob: await blob(),
    filename: disposition.filename,
    contentType: response.headers.get("content-type") || "application/octet-stream",
  };
}

/** Returns `undefined` if the header does not describe a file. */
export function parseDisposition(header: string | null): { filename: string | undefined } | undefined {
  const type = header?.split(";", 1)[0] ?? "";
  if (!header || !/^(attachment|inline)$/i.test(type.trim())) return undefined;

  const params = new Map<string, string>();
  // Sticky, so what is inside a quoted string is never read as a parameter.
  const param = /;\s*([^=;\s"]*)\s*(?:=\s*(?:"((?:[^"\\]|\\.)*)"\s*|([^";]*)))?/gy;
  for (const [, name = "", quoted, token = ""] of header.slice(type.length).matchAll(param)) {
    const key = name.toLowerCase();
    if (!params.has(key)) params.set(key, quoted?.replace(/\\(.)/g, "$1") ?? token.trim());
  }
  return { filename: decodeExtended(params.get("filename*")) || params.get("filename") || undefined };
}

/** Decodes `UTF-8'en'%E2%82%AC` (RFC 5987). */
function decodeExtended(value = ""): string | undefined {
  const encoded = /^utf-8'[^']*'(.*)$/i.exec(value)?.[1];
  try {
    return encoded && decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
}
