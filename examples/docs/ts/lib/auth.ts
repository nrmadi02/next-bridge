import type { NextRequest } from "next/server";
import { ErrUnauthorized } from "next-go-bridge/server";
import { findSession } from "./sessions";

/** Returns the user who sent the request, or throws an UNAUTHORIZED error. */
export async function requireUser(request: NextRequest) {
  const id = request.cookies.get("session")?.value;
  const session = id && (await findSession(id)); // if it throws, the caller gets INTERNAL_SERVER_ERROR
  if (!session) throw ErrUnauthorized.new("You are not logged in");
  return session.user;
}
