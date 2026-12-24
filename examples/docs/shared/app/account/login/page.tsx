"use client";

import { type FormEvent, useState } from "react";
import { api } from "@/lib/api.renew";

export default function Page() {
  const [message, setMessage] = useState("");

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const result = await api.auth.login.safe({
      body: { user: String(form.get("user")), password: String(form.get("password")) },
    });
    if (result.ok) location.assign("/account");
    else setMessage(result.error.code);
  }

  return (
    <form onSubmit={login}>
      <input name="user" aria-label="Name" />
      <input name="password" aria-label="Password" type="password" />
      <button>Log in</button>
      <p>{message}</p>
    </form>
  );
}
