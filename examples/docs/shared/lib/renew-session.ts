import { api } from "./api.client";

/** Only for this example. A real app sends a refresh token, and not a password. */
export async function renewSession() {
  await api.session.login({ body: { user: "ann", password: "example-ann" } });
}
