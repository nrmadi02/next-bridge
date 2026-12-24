import { type NextRequest, NextResponse } from "next/server";

/** Renews the tokens before the page renders, because a Server Component cannot set cookies. */
export async function proxy(request: NextRequest) {
  const token = request.cookies.get("refresh_token")?.value;
  if (!token || request.cookies.has("access_token")) return NextResponse.next();

  // The address is never from the request: with a forged one, the token would go to another server.
  const base = process.env.NEXT_BRIDGE_URL?.replace(/\/+$/, "") || `http://127.0.0.1:${process.env.PORT || 3000}`;
  let renewed: Response;
  try {
    renewed = await fetch(`${base}${request.nextUrl.basePath}/api/auth`, {
      method: "PUT",
      headers: { Cookie: `refresh_token=${encodeURIComponent(token)}` },
      redirect: "manual",
      cache: "no-store",
    });
  } catch (error) {
    console.error("The tokens were not renewed", error);
    return NextResponse.next(); // the page then finds no user
  }

  const cookies = new NextResponse(null, { headers: renewed.headers }).cookies.getAll();
  for (const { name, value } of cookies) request.cookies.set(name, value); // for the page or the route
  const response = NextResponse.next({ request: { headers: request.headers } });
  for (const cookie of cookies) response.cookies.set(cookie); // for the browser
  response.headers.set("Cache-Control", "private, no-store"); // a CDN must not store the tokens
  return response;
}

/** The pages that need the user, and the routes that a link opens. Never /api/auth, which would call itself. */
export const config = { matcher: ["/account/:path*", "/api/account/export"] };
