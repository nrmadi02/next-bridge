import { createClient } from "next-go-bridge/client";
import { manifest } from "../.next-bridge/generated/manifest.client";
import { validators } from "../.next-bridge/generated/manifest.validators";

// #region client
let renewal: Promise<boolean> | undefined;
let renewals = 0;

export const api = createClient(manifest, {
  validators,
  fetch: async (request) => {
    const before = renewals;
    const copy = request.clone(); // the body of a request can be read only once
    const response = await fetch(request);
    if (response.status !== 401 || isAuth(request)) return response;

    // If the tokens are new since the request was sent, it only has to be sent again.
    if (before === renewals) {
      // Calls that fail at the same time wait for the same renewal.
      renewal ??= renew().finally(() => (renewal = undefined));
      if (!(await renewal)) return response; // so the call fails with UNAUTHORIZED
    }
    return fetch(copy);
  },
});
// #endregion

/** A wrong password is a 401 too, and so is a refresh token that has ended. New tokens do not help there. */
const isAuth = (request: Request) => /\/api\/auth\/?$/.test(new URL(request.url).pathname);

/** Returns false if the user has to log in again. */
async function renew(): Promise<boolean> {
  const result = await api.auth.refresh.safe();
  if (result.ok) renewals++;
  else if (result.error.code !== "UNAUTHORIZED") throw result.error; // for example without a network
  return result.ok;
}
