import { type NextRequest, NextResponse } from "next/server";

/** Only a shortcut to the login page. Every value of the cookie passes, also a wrong one. */
export function proxy(request: NextRequest) {
  if (request.cookies.has("session")) return NextResponse.next();
  return NextResponse.redirect(new URL("/login", request.url));
}

export const config = { matcher: ["/notes"] };
