import { randomBytes } from "node:crypto";
import type { User } from "./users";

// A real app keeps the sessions in a database.

// #region shared
type Session = { user: User; expires: number };

const shared = globalThis as typeof globalThis & { sessions?: Map<string, Session> };

export const sessions: Map<string, Session> = (shared.sessions ??= new Map());
// #endregion

/** In seconds. */
export const sessionLifetime = 7 * 24 * 60 * 60;

/** Returns a random ID, which only the browser of the user may know. */
export async function newSession(user: User): Promise<string> {
  const id = randomBytes(32).toString("hex");
  sessions.set(id, { user, expires: Date.now() + sessionLifetime * 1000 });
  return id;
}

export async function findSession(id: string): Promise<Session | undefined> {
  const session = sessions.get(id);
  return session && session.expires > Date.now() ? session : undefined;
}

/** Does nothing if the session has ended in the meantime. */
export async function extendSession(id: string): Promise<void> {
  const session = sessions.get(id);
  if (session) session.expires = Date.now() + sessionLifetime * 1000;
}

export async function endSession(id: string): Promise<void> {
  sessions.delete(id);
}
