import { Suspense } from "react";
import { unstable_serialize } from "swr";
import { api } from "@/lib/api.server";
import { Notes } from "./notes";
import { Providers } from "./providers";

async function PrefetchedNotes() {
  const [key, fetcher] = api.notes.list.swr();
  return (
    <Providers fallback={{ [unstable_serialize(key)]: await fetcher() }}>
      <Notes />
    </Providers>
  );
}

export default function Page() {
  return (
    <Suspense>
      <PrefetchedNotes />
    </Suspense>
  );
}
