import { createServerClient } from "next-bridge/client/server";
import { manifest } from "../.next-bridge/generated/manifest.server";

export const api = createServerClient(manifest, { baseUrl: "https://internal.example.com" });
