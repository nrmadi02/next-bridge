"use client";

import { isTemporaryError } from "next-go-bridge/client";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";

export function Providers({ fallback, children }: { fallback: Record<string, unknown>; children: ReactNode }) {
  return (
    <SWRConfig
      value={{
        fallback,
        provider: () => new Map(), // a new cache for each visit, because an old one would hide `fallback`
        shouldRetryOnError: isTemporaryError,
      }}
    >
      {children}
    </SWRConfig>
  );
}
