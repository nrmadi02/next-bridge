"use client";

import type { ReactNode } from "react";
import { SWRConfig } from "swr";
import { isTemporary } from "@/lib/retry";

export function Providers({ fallback, children }: { fallback: Record<string, unknown>; children: ReactNode }) {
  return (
    <SWRConfig
      value={{
        fallback,
        provider: () => new Map(), // a new cache for each visit, because an old one would hide `fallback`
        shouldRetryOnError: isTemporary,
      }}
    >
      {children}
    </SWRConfig>
  );
}
