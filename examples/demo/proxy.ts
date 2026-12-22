import { NextResponse } from "next/server";

/** Next.js buffers the bodies of the requests that `matcher` selects, and cuts them off after 10 MB. */
export function proxy() {
  return NextResponse.next({ headers: { "x-proxied": "yes" } });
}

// Only for the tests in tests/contract/files.test.ts.
export const config = { matcher: ["/api/go/lab/big/proxied", "/api/ts/lab/big/proxied"] };
