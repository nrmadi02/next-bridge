import { createClient } from "next-go-bridge/client";
import { manifest } from "../.next-bridge/generated/manifest.client";
import { validators } from "../.next-bridge/generated/manifest.validators";

const csrfToken = () => document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? "";

export const api = createClient(manifest, {
  validators,
  fetch: async (request) => {
    request.headers.set("X-CSRF-Token", csrfToken());
    const response = await fetch(request);
    if (response.status === 401) location.assign("/login");
    return response;
  },
});
