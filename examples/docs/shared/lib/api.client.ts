import { createClient } from "next-go-bridge/client";
import { manifest } from "../.next-bridge/generated/manifest.client";

export const api = createClient(manifest);
