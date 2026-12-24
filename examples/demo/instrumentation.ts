/** Writes the errors to the log of the server, where tests/contract/internal-errors.test.ts looks for them. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "edge") return;
  const { onInternalError } = await import("next-go-bridge/server");
  onInternalError((error, request) => {
    const id = request.headers.get("x-report-id");
    if (id) console.log(`[reported] ${id}: ${error instanceof Error ? error.message : error}`);
  });
}
