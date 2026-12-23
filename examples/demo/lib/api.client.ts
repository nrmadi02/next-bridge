import { createClient } from "next-go-bridge/client";
import { manifest } from "../.next-bridge/generated/manifest.client";
import { validators } from "../.next-bridge/generated/manifest.validators";

export const api = createClient(manifest, { validators });
