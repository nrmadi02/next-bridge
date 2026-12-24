// #region tokens
import { createHash, randomBytes } from "node:crypto";
import type { User } from "./users";

/** In seconds. */
export const lifetimes = {
  access: 15 * 60,
  login: 30 * 24 * 60 * 60, // then the user must log in again
  grace: 10,
};

/** For the cookies of the user. Do not write them to a log. */
export type Tokens = { access: string; refresh: string; accessLifetime: number; loginLifetime: number };

type Login = { user: User; expires: number };
type AccessToken = { login: string; expires: number };
/** `replaced` is set when the token, or another one of the same age, is used. */
type RefreshToken = { login: string; replaced?: number };
type Store = { logins: Map<string, Login>; access: Map<string, AccessToken>; refresh: Map<string, RefreshToken> };

/** Use a database here. Its tables have the same fields. Only the hash of a token is stored. */
const shared = globalThis as typeof globalThis & { tokens?: Store };
export const store: Store = (shared.tokens ??= { logins: new Map(), access: new Map(), refresh: new Map() });

const newToken = () => randomBytes(32).toString("hex");
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

/** Begins a new login. Check the password first. */
export async function startLogin(user: User): Promise<Tokens> {
  const id = newToken();
  store.logins.set(id, { user, expires: Date.now() + lifetimes.login * 1000 });
  return issue(id);
}

/**
 * Replaces a refresh token. Returns undefined if the user has to log in again.
 * Nothing else runs in between, because there is no `await`. In a database, all of this is one
 * transaction that first locks the row of the login.
 */
export async function renewTokens(refresh: string): Promise<Tokens | undefined> {
  const now = Date.now();
  const used = store.refresh.get(hashOf(refresh));
  const login = used && store.logins.get(used.login);
  if (!login || login.expires <= now) return undefined;

  if (used.replaced !== undefined && now - used.replaced > lifetimes.grace * 1000) {
    // Two callers have this token, and one of them may have stolen it. So the login ends for both.
    store.logins.delete(used.login);
    return undefined;
  }
  if (used.replaced === undefined) {
    for (const other of store.refresh.values()) {
      if (other.login === used.login) other.replaced ??= now;
    }
  }
  return issue(used.login);
}

/** Ends the login that a refresh token belongs to. All of its tokens stop working. */
export async function endLogin(refresh: string): Promise<void> {
  const token = store.refresh.get(hashOf(refresh));
  if (token) store.logins.delete(token.login);
}

/** Returns the user that an access token belongs to. */
export async function findUser(access: string): Promise<User | undefined> {
  const now = Date.now();
  const token = store.access.get(hashOf(access));
  const login = token && store.logins.get(token.login);
  return login && token.expires > now && login.expires > now ? login.user : undefined;
}

function issue(id: string): Tokens {
  const [access, refresh, now] = [newToken(), newToken(), Date.now()];
  store.access.set(hashOf(access), { login: id, expires: now + lifetimes.access * 1000 });
  store.refresh.set(hashOf(refresh), { login: id });
  const loginLifetime = Math.floor((store.logins.get(id)!.expires - now) / 1000);
  return { access, refresh, accessLifetime: lifetimes.access, loginLifetime };
}
// #endregion

// The tests in the browser cannot wait for 15 minutes.
lifetimes.access = Number(process.env.DOCS_ACCESS_SECONDS) || lifetimes.access;
lifetimes.grace = Number(process.env.DOCS_GRACE_SECONDS) || lifetimes.grace;
