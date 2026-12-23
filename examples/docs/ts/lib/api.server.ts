import { createServerClient } from "next-go-bridge/client/server";
import { direct } from "../.next-bridge/generated/manifest.direct";
import { manifest } from "../.next-bridge/generated/manifest.server";

export const api = createServerClient(manifest, { direct });
