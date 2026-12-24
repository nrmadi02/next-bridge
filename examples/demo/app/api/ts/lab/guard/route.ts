import { defineFile, defineHandler, defineStream, ErrConflict } from "next-go-bridge/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { createBody } from "@/lib/files";
import { file } from "@/lib/schemas";
import { saveBody } from "./schema";

export const POST = defineHandler({
  before: requireUser,
  body: saveBody,
  handler: async function save({ request, body }) {
    const user = await requireUser(request);
    if (body.text === "conflict") throw ErrConflict.new("conflict");
    return { user: user.name, text: body.text };
  },
});

export const PATCH = defineStream({
  before: requireUser,
  /** `chunks` is the number of chunks. With 0, the handler fails. */
  body: z.object({ chunks: z.int32().max(10) }),
  handler: async function* play({ request, body }) {
    const user = await requireUser(request);
    if (body.chunks === 0) throw ErrConflict.new("conflict");
    for (let i = 0; i < body.chunks; i++) yield { user: user.name };
  },
});

export const GET = defineFile({
  before: requireUser,
  /** `size` is the size of the file. With 0, the handler fails. */
  query: z.object({ size: z.coerce.number<number>().pipe(z.int32()) }),
  handler: async function open({ request, query: { size } }) {
    await requireUser(request);
    if (size === 0) throw ErrConflict.new("conflict");
    return { body: createBody({ id: undefined, size, signal: request.signal, end: () => {} }) };
  },
});

export const PUT = defineHandler({
  before: requireUser,
  form: z.object({ file }),
  handler: async function upload({ request, form }) {
    const user = await requireUser(request);
    return { user: user.name, size: form.file.size };
  },
});
