import { proxy as renewTokens } from "./lib/proxy.tokens";
// #region session
import { type NextRequest, NextResponse } from "next/server";

/** Only a shortcut to the login page. Every value of the cookie passes, also a wrong one. */
export function proxy(request: NextRequest) {
  // #endregion
  // The other pages belong to docs/guide/refresh-tokens.md. An app has only one proxy.ts.
  if (request.nextUrl.pathname !== "/notes") return renewTokens(request);
  // #region session
  if (request.cookies.has("session")) return NextResponse.next();
  return NextResponse.redirect(new URL("/login", request.url));
}

export const config = {
  matcher: [
    "/notes",
    // #endregion
    // The pages of lib/proxy.tokens.ts. Its test compares them.
    "/account/:path*",
    "/api/account/export",
    // #region session
  ],
};
// #endregion
