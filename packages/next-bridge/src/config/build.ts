import { formatDiagnostic } from "../cli/gen";
import { syncGoModule } from "../codegen/gomod";
import { generate } from "../codegen/index";
import type { NextOptions } from "../codegen/ir";
import { findRouteFiles } from "../codegen/scan-ts";

export type BuildOptions = {
  /** The folder with next.config. */
  root: string;
  /** Whether `experimental.goRoutes` is on. */
  goRoutes: boolean;
  /** Absolute. */
  turbopackRoot?: string;
  /** Relative to `root`. */
  tsconfigPath?: string;
} & Partial<NextOptions>;

/** Set after a successful build, for the processes that `next build` starts, which load the config again. */
const variable = "NEXT_BRIDGE_BUILD_ROOT";

/** For `next build`. Throws if the code cannot be generated, which stops the build. */
export async function build(options: BuildOptions): Promise<void> {
  const { root, basePath, trailingSlash, tsconfigPath } = options;
  if (process.env[variable] === root) return;
  await prepareGo(options, true);
  const { diagnostics } = await generate({ root, basePath, trailingSlash, tsconfigPath });
  const text = diagnostics.map(formatDiagnostic).join("\n");
  if (diagnostics.some(({ severity }) => severity === "error")) {
    throw withoutStack(new Error(`next-bridge: the code could not be generated because of these errors.\n${text}`));
  }
  if (text) console.warn(text);
  process.env[variable] = root;
}

const printed = new Set<string>();

/** Makes go.mod ready for the Go scanner and for Next. Does nothing if there is no route.go. */
export async function prepareGo({ root, goRoutes, turbopackRoot }: BuildOptions, download: boolean): Promise<void> {
  const [route] = (await findRouteFiles(root)).go;
  if (route && !goRoutes) {
    throw withoutStack(
      new Error(
        `next-bridge: ${route} is a Go route, but Go routes are not enabled in Next.js. ` +
          "Add `experimental: { goRoutes: true }` to next.config.",
      ),
    );
  }
  const { changed, warnings } = await syncGoModule({ root, turbopackRoot, download });
  for (const file of changed) console.log(`next-bridge: updated ${file}`);
  for (const warning of warnings) {
    if (!printed.has(warning)) console.warn(warning);
    printed.add(warning);
  }
}

/** Next prints the stack, but the problem is in the code of the user. */
function withoutStack(error: Error): Error {
  error.stack = error.message;
  return error;
}
