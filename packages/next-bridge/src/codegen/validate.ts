import type { Diagnostic, DiagnosticCode, RouteIR, RouteParam } from "./ir";

/**
 * Maps a route file, relative to the app root, to its URL pattern, namespace, and params.
 * The Go scanner implements the same rules; test/fixtures/ir/route-paths.json covers both.
 */
export function mapRoutePath(file: string): Pick<RouteIR, "path" | "namespace" | "params"> {
  const segments = file
    .replace(/^(src\/)?app\//, "")
    .split("/")
    .slice(0, -1)
    // Groups and parallel route slots are not part of the URL.
    .filter((segment) => !/^\(.*\)$|^@/.test(segment))
    // A folder cannot start with "_" without being private, so Next accepts "%5F" for it.
    .map((segment) => segment.replaceAll("%5F", "_"));
  return {
    path: `/${segments.join("/")}`,
    namespace: staticSegments(segments).map(camelCase),
    params: segments.flatMap((segment) => parseParam(segment) ?? []),
  };
}

function parseParam(segment: string): RouteParam | undefined {
  const match = /^\[\[\.\.\.(.+)\]\]$|^\[\.\.\.(.+)\]$|^\[(.+)\]$/.exec(segment);
  if (!match) return undefined;
  const [, optional, required, single] = match;
  if (optional !== undefined) return { name: optional, catchAll: "optional" };
  if (required !== undefined) return { name: required, catchAll: "required" };
  return { name: single!, catchAll: false };
}

/** Folder names that become the namespace, given all segments including the leading "api". */
const staticSegments = (segments: string[]) => segments.slice(1).filter((segment) => !parseParam(segment));

const camelCase = (segment: string) =>
  segment.replace(/[^\p{L}\p{Nd}_$]+(.?)/gu, (_, next: string) => next.toUpperCase());

/**
 * Checks the merged routes of both scanners, and `files`, all route files of the app. Reports errors
 * 1-4 and 13 of section 4.2 of the design for both runtimes, and 5, 7, and 8 for TS. For TS, 6 is not
 * visible in syntax and is rejected by the types of the builders. The Go scanner reports 5-11 for Go.
 */
export function validate(input: RouteIR[], files: string[]): Diagnostic[] {
  const routes = input.toSorted((a, b) => compareLocation(a.source, b.source));
  return [
    ...checkFiles(files),
    ...checkOperations(routes),
    ...checkFolders(routes),
    ...routes.filter((route) => route.runtime === "ts").flatMap(checkTsOptions),
  ].sort(compareLocation);
}

/**
 * Equal for URL patterns that Next cannot tell apart, such as "/api/[id]" and "/api/[slug]". Also for a required and
 * an optional catch-all: `next build` accepts both together, but `next dev` stops.
 */
const patternKey = (path: string) =>
  path
    .split("/")
    .map((segment) => {
      const param = parseParam(segment);
      return param ? `[${Boolean(param.catchAll)}]` : `/${segment}`;
    })
    .join("");

/** Looks at files instead of routes, because a handler without the SDK is not in the routes. */
function checkFiles(files: string[]): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const seen = new Map<string, { file: string; path: string }>();
  for (const file of files.toSorted()) {
    const { path } = mapRoutePath(file);
    const key = patternKey(path);
    const first = seen.get(key);
    if (!first) {
      seen.set(key, { file, path });
      continue;
    }
    const conflict =
      first.path === path
        ? `The URL ${path} already belongs to ${first.file}.`
        : `The URL ${path} matches the same requests as ${first.path} of ${first.file}.`;
    diagnostics.push(
      error(
        "duplicate-route",
        { file, line: 1 },
        `${conflict} Next.js serves only one route file for each URL.`,
        "Delete one of the two files, or move it to a folder with another URL.",
      ),
    );
  }
  return diagnostics;
}

const reserved = new Set(["then", "__proto__"]);

function checkOperations(routes: RouteIR[]): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const operations = new Map<string, RouteIR>();
  /** The first route below each namespace, with the folder name behind its last part. */
  const namespaces = new Map<string, { route: RouteIR; folder: string }>();
  for (const route of routes) {
    foldersOf(route).forEach((folder, index) => {
      const id = route.namespace.slice(0, index + 1).join(".");
      if (!namespaces.has(id)) namespaces.set(id, { route, folder });
    });
  }

  for (const route of routes) {
    const { source, name } = route;
    const id = [...route.namespace, name].join(".");

    if (reserved.has(name)) {
      diagnostics.push(
        error("reserved-name", source, `Operation name "${name}" is reserved.`, "Rename the handler function."),
      );
    }

    // Keyed by folder names, so folders that collide are only reported as `segment-collision`.
    const key = [...foldersOf(route), name].join("/");
    const first = operations.get(key);
    if (!first) {
      operations.set(key, route);
    } else if (first.source.file === source.file || patternKey(first.path) !== patternKey(route.path)) {
      // Otherwise, one of the two files has to go, which is reported as `duplicate-route`.
      diagnostics.push(
        error(
          "duplicate-operation",
          source,
          `Operation "${id}" is already defined at ${first.source.file}:${first.source.line}.`,
          "Rename one of the two handler functions.",
        ),
      );
    }

    const namespace = namespaces.get(id);
    if (namespace) {
      diagnostics.push(
        error(
          "operation-namespace-conflict",
          source,
          `Operation "${id}" has the same name as the namespace of ${namespace.route.source.file}.`,
          `Rename the handler function "${name}" or the folder "${namespace.folder}".`,
        ),
      );
    }
  }
  return diagnostics;
}

function checkFolders(routes: RouteIR[]): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  /** For each parent folder and camelCase name: the folders with that name, and their first route. */
  const seen = new Map<string, Map<string, RouteIR>>();
  for (const route of routes) {
    const folders = foldersOf(route);
    folders.forEach((folder, index) => {
      const name = route.namespace[index]!;
      const key = [...folders.slice(0, index), name].join("/");
      const siblings = seen.get(key) ?? new Map<string, RouteIR>();
      seen.set(key, siblings);
      if (siblings.has(folder)) return;
      const [other] = siblings;
      siblings.set(folder, route);

      if (reserved.has(name)) {
        diagnostics.push(
          error(
            "reserved-name",
            route.source,
            `Folder "${folder}" becomes the namespace "${name}", which is reserved.`,
            "Rename the folder.",
          ),
        );
      }
      if (other) {
        diagnostics.push(
          error(
            "segment-collision",
            route.source,
            `Folder "${folder}" becomes "${name}", the same name as folder "${other[0]}" of ${other[1].source.file}.`,
            "Rename one of the two folders.",
          ),
        );
      }
    });
  }
  return diagnostics;
}

function checkTsOptions({ method, params, source, ts }: RouteIR): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const schemas = ts?.schemas ?? {};
  const at = (option: keyof typeof schemas) => ({ file: source.file, line: schemas[option]?.line ?? source.line });

  if (params.length > 0 && !schemas.params) {
    const names = params.map((param) => `"${param.name}"`).join(", ");
    const [segments, keys] = params.length > 1 ? ["segments", "keys"] : ["segment", "key"];
    diagnostics.push(
      error(
        "path-param-mismatch",
        source,
        `The route has the dynamic ${segments} ${names}, but the handler has no "params" schema.`,
        `Add a "params" schema with the ${keys} ${names}.`,
      ),
    );
  }
  if (params.length === 0 && schemas.params) {
    diagnostics.push(
      error(
        "path-param-mismatch",
        at("params"),
        `The handler has a "params" schema, but the route has no dynamic segments.`,
        `Remove "params", or move the file into a folder such as "[id]".`,
      ),
    );
  }
  if (schemas.query && schemas.form) {
    diagnostics.push(
      error(
        "query-with-form",
        at("form"),
        `"query" and "form" cannot be used in the same operation.`,
        `Move the query fields into "form", or remove "form".`,
      ),
    );
  }
  if (method === "GET") {
    for (const option of ["body", "form"] as const) {
      if (!schemas[option]) continue;
      diagnostics.push(
        error(
          "body-not-allowed",
          at(option),
          `A GET operation cannot have "${option}".`,
          `Use "query", or export the handler as POST, PUT, PATCH, or DELETE.`,
        ),
      );
    }
  } else if (schemas.body && schemas.form) {
    diagnostics.push(
      error(
        "body-not-allowed",
        at("body"),
        `"body" and "form" cannot be used in the same operation.`,
        `Move the body fields into "form", or remove "form".`,
      ),
    );
  }
  return diagnostics;
}

/** The folder names behind `route.namespace`, before camelCase. */
const foldersOf = (route: RouteIR) => staticSegments(route.path.slice(1).split("/"));

function compareLocation(a: { file: string; line: number }, b: { file: string; line: number }): number {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  return a.line - b.line;
}

function error(
  code: DiagnosticCode,
  { file, line }: { file: string; line: number },
  message: string,
  hint: string,
): Diagnostic {
  return { severity: "error", code, message, hint, file, line };
}
