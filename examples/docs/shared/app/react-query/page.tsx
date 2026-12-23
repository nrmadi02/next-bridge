import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import { Suspense } from "react";
import { api } from "@/lib/api.server";
import { Notes } from "./notes";
import { Providers } from "./providers";

async function PrefetchedNotes() {
  const queryClient = new QueryClient(); // a new one for each request, so that visitors share nothing
  await queryClient.prefetchQuery(api.notes.list.queryOptions());
  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <Notes />
    </HydrationBoundary>
  );
}

export default function Page() {
  return (
    <Providers>
      <Suspense>
        <PrefetchedNotes />
      </Suspense>
    </Providers>
  );
}
