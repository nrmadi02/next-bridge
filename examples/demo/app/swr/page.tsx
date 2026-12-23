import { Suspense } from "react";
import { unstable_serialize } from "swr";
import { api } from "@/lib/api.server";
import { type Runtime, runtimes } from "@/lib/calls";
import { Posts } from "./posts";
import { Providers } from "./providers";

export default function SwrPage() {
  return (
    <main>
      <h1>SWR</h1>
      {runtimes.map((runtime) => (
        // Only needed with cacheComponents: the calls forward the cookies, so they run for each request.
        <Suspense key={runtime}>
          <PrefetchedPosts runtime={runtime} />
        </Suspense>
      ))}
    </main>
  );
}

/** Loads the list on the server. The browser client has the same key, so it finds the list in `fallback`. */
async function PrefetchedPosts({ runtime }: { runtime: Runtime }) {
  const [key, fetcher] = api[runtime].posts.list.swr();
  return (
    <Providers fallback={{ [unstable_serialize(key)]: await fetcher() }}>
      <Posts runtime={runtime} />
    </Providers>
  );
}
