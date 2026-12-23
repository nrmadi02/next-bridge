import { createServerClient } from "next-go-bridge/client/server";
import { direct } from "../.next-bridge/generated/manifest.direct";
import { manifest } from "../.next-bridge/generated/manifest.server";

/**
 * Calls the `route.ts` files without HTTP, and `route.go` files over HTTP. In a file of its own, because
 * every page that imports it also gets the code of all `route.ts` files.
 */
export const api = createServerClient(manifest, { direct });
