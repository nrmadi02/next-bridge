"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { isTemporaryError } from "next-go-bridge/client";
import { type ReactNode, useState } from "react";

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60_000, // with 0, the browser loads prefetched data again right away
            retry: (failures, error) => failures < 3 && isTemporaryError(error),
          },
        },
      }),
  );
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
