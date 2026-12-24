import { redirect } from "next/navigation";
import { api } from "@/lib/api.server";

/** Sends visitors without a session to the login page. */
export async function requireLogin(loginUrl = "/login") {
  const session = await api.session.current.safe();
  if (session.ok) return session.data;
  if (session.error.code === "UNAUTHORIZED") redirect(loginUrl);
  throw session.error;
}
