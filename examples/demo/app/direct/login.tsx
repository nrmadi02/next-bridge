"use client";

import { useActionState } from "react";
import { loginAndRead } from "./actions";

export function Login() {
  const [user, login] = useActionState((_user: string, form: FormData) => loginAndRead(form), "nobody");
  return (
    <form action={login}>
      <label>
        User <input name="user" defaultValue="alice" />
      </label>
      <button>Log in</button>
      <p>
        The action says: <b data-testid="action-user">{user}</b>
      </p>
    </form>
  );
}
