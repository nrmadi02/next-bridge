import { redirect } from "next/navigation";
import { api } from "@/lib/api.server";

/** Sends visitors without a session to the login page. */
export async function requireLogin() {
  const session = await api.session.current.safe();
  if (session.ok) return session.data;
  if (session.error.code === "UNAUTHORIZED") redirect("/login");
  throw session.error;
}
