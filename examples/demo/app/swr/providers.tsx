"use client";

import type { ReactNode } from "react";
import { SWRConfig } from "swr";

export function Providers({ fallback, children }: { fallback: Record<string, unknown>; children: ReactNode }) {
  // The cache is new for each visit of the page. An old one would hide the list that the server has just loaded.
  return <SWRConfig value={{ fallback, provider: () => new Map() }}>{children}</SWRConfig>;
}
