// Not read by the scanner.
import { defineError } from "next-go-bridge/server";

export const ErrInsufficientStock = defineError<{ available: number }>()("INSUFFICIENT_STOCK", 409);
export const ErrLocked = defineError("LOCKED", 423);
