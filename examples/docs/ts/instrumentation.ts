export async function register() {
  if (process.env.NEXT_RUNTIME === "edge") return;
  const { onInternalError } = await import("next-go-bridge/server");
  const { report } = await import("./lib/error-service");
  onInternalError((error, request) => report(error, { method: request.method, path: request.nextUrl.pathname }));
}
