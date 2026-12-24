// #region user
import { defineGuard, ErrForbidden, ErrUnauthorized } from "next-go-bridge/server";
import { findSession } from "./sessions";

/** Returns the user who sent the request, or throws an UNAUTHORIZED error. */
export const requireUser = defineGuard(async (request) => {
  const id = request.cookies.get("session")?.value;
  const session = id && (await findSession(id)); // if it throws, the caller gets INTERNAL_SERVER_ERROR
  if (!session) throw ErrUnauthorized.new("You are not logged in");
  return session.user;
});
// #endregion

// #region admin
/** Returns the user, and rejects everyone who is not an admin. */
export const requireAdmin = defineGuard(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") throw ErrForbidden.new("Only an admin can do this");
  return user;
});
// #endregion
