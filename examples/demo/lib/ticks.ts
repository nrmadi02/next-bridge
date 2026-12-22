import type { Operations } from "./calls";

/** `limit`: the server says nothing more after this number of chunks. */
export type TicksOptions = { id: string; limit?: number };
export type TicksRead = { indexes: number[]; probes: (string | null)[]; leftAt: number };

/** Reads two chunks of a stream that never ends, and leaves it. The page and the action finish only then. */
export async function readTicks(api: Operations, options: TicksOptions): Promise<TicksRead> {
  const read: TicksRead = { indexes: [], probes: [], leftAt: 0 };
  for await (const { index, probe } of api.lab.ticks.watch.stream({ every: 20, ...options })) {
    read.indexes.push(index);
    read.probes.push(probe);
    if (index === 1) break;
  }
  read.leftAt = Date.now();
  return read;
}
