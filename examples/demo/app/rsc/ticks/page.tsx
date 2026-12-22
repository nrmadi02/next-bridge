import { Suspense } from "react";
import { api } from "@/lib/api.server";
import { readTicks } from "@/lib/ticks";

type Props = { searchParams: Promise<{ runtime?: string; id?: string; limit?: string }> };

export default function TicksPage(props: Props) {
  return (
    <Suspense>
      <Ticks {...props} />
    </Suspense>
  );
}

async function Ticks({ searchParams }: Props) {
  const { runtime, id = "page", limit } = await searchParams;
  const read = await readTicks(runtime === "go" ? api.go : api.ts, { id, limit: limit ? Number(limit) : undefined });
  return <pre data-testid="ticks">{JSON.stringify(read)}</pre>;
}
