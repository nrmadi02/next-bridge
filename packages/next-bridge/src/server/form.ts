import { ErrBadRequest } from "./errors";
import { readBody } from "./guard";

/** Reads a multipart form into memory. No body is an empty form. */
export async function readForm(request: Request, maxBodySize: number): Promise<FormData> {
  const form = new FormData();
  const bytes = await readBody(request, maxBodySize, "multipart/form-data");
  if (!bytes) return form;

  let parsed: FormData;
  try {
    // The boundary is in the content type. The parser rejects a form without its final boundary.
    parsed = await new Response(bytes, { headers: { "content-type": request.headers.get("content-type")! } }).formData();
  } catch {
    throw ErrBadRequest.new(
      "The request body is not a valid form, or it was cut off. Next.js cuts off large bodies if proxy.ts matches the " +
        "route; raise experimental.proxyClientMaxBodySize in next.config to allow them.",
    );
  }

  for (const [name, value] of parsed) {
    if (typeof value === "string") {
      form.append(name, value);
      continue;
    }
    const filename = value.name.slice(value.name.lastIndexOf("/") + 1);
    // An <input type="file"> without a file sends a part without a name and content.
    if (filename !== "" || value.size > 0) form.append(name, value, filename);
  }
  return form;
}
