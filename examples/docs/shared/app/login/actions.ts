"use server";

import { api } from "@/lib/api.server";

export async function login(form: FormData) {
  await api.session.login({
    body: { user: String(form.get("user")), password: String(form.get("password")) },
  });
}
