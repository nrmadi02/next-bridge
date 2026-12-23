"use server";

import { api } from "@/lib/api.direct";

/** Logs in and asks who is logged in, in the same action. */
export async function loginAndRead(form: FormData): Promise<string> {
  await api.ts.session.login({ body: { user: String(form.get("user")) } });
  return (await api.ts.session.current()).user;
}
