import type { OpMeta } from "../codegen/ir";
import { expandInput } from "./request";
import type { CallOptions } from "./types";

type Run<Options> = (input?: unknown, options?: Options) => Promise<unknown>;

/** The members for React Query and SWR. They return plain values, so neither library is imported. */
export function buildAdapters<Options extends CallOptions>(op: OpMeta, run: Run<Options>) {
  if (op.method !== "GET") {
    return {
      mutationOptions: (options?: Options) => ({
        mutationKey: [op.id],
        // The second argument is React Query's context, not our options.
        mutationFn: (input?: unknown) => run(input, options),
      }),
    };
  }

  const queryKey = (input?: unknown) => keyOf(op, input);
  return {
    queryKey,
    queryOptions: (input?: unknown, options?: Options) => ({
      queryKey: queryKey(input),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const data = await run(input, { ...options, signal } as Options);
        // React Query rejects `undefined`.
        return data === undefined ? null : data;
      },
    }),
    swr: (input?: unknown, options?: Options) => [queryKey(input), () => run(input, options)],
  };
}

/**
 * The input is reduced to JSON values, so that the key has the same hash after hydration. It is not checked,
 * because a key is also made for a query that is disabled until its input is complete.
 */
function keyOf(op: OpMeta, input: unknown = {}): unknown[] {
  const text = JSON.stringify([op.id, expandInput(op, input)], (_name, value) =>
    typeof value === "bigint" ? String(value) : value,
  );
  const [id, value] = JSON.parse(text);
  return JSON.stringify(value) === "{}" ? [id] : [id, value];
}
