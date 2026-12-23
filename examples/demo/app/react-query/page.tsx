import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import { Suspense } from "react";
import { api } from "@/lib/api.server";
import { type Runtime, runtimes } from "@/lib/calls";
import { Posts } from "./posts";
import { Providers } from "./providers";

export default function ReactQueryPage() {
  return (
    <main>
      <h1>React Query</h1>
      <Providers>
        {runtimes.map((runtime) => (
          // Only needed with cacheComponents: the calls forward the cookies, so they run for each request.
          <Suspense key={runtime}>
            <PrefetchedPosts runtime={runtime} />
          </Suspense>
        ))}
      </Providers>
    </main>
  );
}

/** Loads the list on the server. The browser client has the same key, so the browser does not load it again. */
async function PrefetchedPosts({ runtime }: { runtime: Runtime }) {
  const queryClient = new QueryClient();
  await queryClient.prefetchQuery(api[runtime].posts.list.queryOptions());
  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <Posts runtime={runtime} />
    </HydrationBoundary>
  );
}
