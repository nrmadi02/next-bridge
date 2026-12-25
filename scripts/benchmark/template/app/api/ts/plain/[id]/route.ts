import type { NextRequest } from "next/server";
import { body, params, query } from "../../schemas";

type Context = { params: Promise<{ id: string }> };
const badRequest = () => Response.json({ error: "bad request" }, { status: 400 });

export async function GET(request: NextRequest, context: Context) {
  const path = params.safeParse(await context.params);
  const search = query.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!path.success || !search.success) return badRequest();
  return Response.json({ id: path.data.id, limit: search.data.limit });
}

export async function POST(request: NextRequest, context: Context) {
  const path = params.safeParse(await context.params);
  const input = body.safeParse(await request.json().catch(() => undefined));
  if (!path.success || !input.success) return badRequest();
  return Response.json({ id: path.data.id, ...input.data });
}
