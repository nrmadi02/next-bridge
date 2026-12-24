import { createClient } from "next-go-bridge/client";
import { manifest } from "../.next-bridge/generated/manifest.client";
import { validators } from "../.next-bridge/generated/manifest.validators";
import { renewSession } from "./renew-session";

// #region client
export const api = createClient(manifest, {
  validators,
  fetch: async (request) => {
    const copy = request.clone(); // the body of a request can be read only once
    const response = await fetch(request);
    if (response.status !== 401) return response;
    try {
      await renewSession();
    } catch {
      return response; // so the call fails with UNAUTHORIZED
    }
    return fetch(copy);
  },
});
// #endregion
