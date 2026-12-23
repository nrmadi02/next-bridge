import { BridgeError } from "next-go-bridge/client";

/** Whether the same request can succeed later. A wrong input or a missing login stays wrong. */
export function isTemporary(error: unknown): boolean {
  if (!(error instanceof BridgeError)) return false;
  return error.code === "NETWORK_ERROR" || (error.status ?? 0) >= 500;
}
