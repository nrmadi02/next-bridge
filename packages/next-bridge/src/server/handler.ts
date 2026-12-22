import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { NextRequest } from "next/server";
import { type ErrorDefinition, ErrValidation, errorResponse, type Issue } from "./errors";
import { assertOrigin, checkOrigin, readJson } from "./guard";
import { createResponse } from "./response";
import type {
  HandlerChecks,
  HandlerInput,
  HandlerOptions,
  RequestOptions,
  RouteHandler,
  Schema,
  TypesOfHandler,
} from "./types";

const DEFAULT_MAX_BODY_SIZE = 1024 * 1024;
/** Keeps the response small if a large array is wrong in every element. Same as the Go SDK. */
const MAX_ISSUES = 1000;

/**
 * Creates a Route Handler from schemas and a named function.
 *
 * ```ts
 * export const PATCH = defineHandler({
 *   params: z.object({ id: z.string() }),
 *   body: z.object({ title: z.string().min(3) }),
 *   errors: [ErrLocked],
 *   handler: async function update({ params, body, request, res }) {
 *     return { id: params.id, title: body.title };
 *   },
 * });
 * ```
 *
 * The result of `handler` is sent as JSON, or as 204 if it is `undefined`.
 */
export function defineHandler<
  P extends Schema | undefined = undefined,
  Q extends Schema | undefined = undefined,
  B extends Schema | undefined = undefined,
  const A extends readonly string[] = [],
  const E extends readonly ErrorDefinition[] = [],
  R = unknown,
>(
  options: HandlerOptions<P, Q, B, A, E, R> & HandlerChecks<P, Q, B, A>,
): RouteHandler<TypesOfHandler<P, Q, B, E, R>> {
  const { handler, errors = [] } = options as HandlerOptions<P, Q, B, A, E, R>;
  const readInput = inputReader(options);

  return async (request: NextRequest, context: { params: Promise<any> }) => {
    try {
      const input = await readInput(request, context);
      const { res, toResponse } = createResponse();
      return toResponse(await handler({ request, res, ...input } as unknown as HandlerInput<P, Q, B>));
    } catch (error) {
      return errorResponse(error, errors);
    }
  };
}

type AnyRequestOptions = RequestOptions<
  Schema | undefined,
  Schema | undefined,
  Schema | undefined,
  readonly string[],
  readonly ErrorDefinition[]
>;
type Input = { params: unknown; query: unknown; body: unknown };

/** Checks the options now, and returns the function that checks a request and reads its input. */
export function inputReader(
  options: AnyRequestOptions,
): (request: NextRequest, context: { params: Promise<any> }) => Promise<Input> {
  const { params, query, body } = options;
  const { arrays = [], maxBodySize = DEFAULT_MAX_BODY_SIZE, trustedOrigins = [] } = options;
  trustedOrigins.forEach(assertOrigin);
  // NaN, for example from a missing environment variable, would turn the limit off.
  if (!Number.isFinite(maxBodySize) || maxBodySize <= 0) {
    throw new RangeError(`maxBodySize must be a positive number of bytes, not ${maxBodySize}`);
  }

  return async (request, context) => {
    checkOrigin(request, trustedOrigins);
    // Read before anything is validated: a body that cannot be used at all is reported on its own.
    const rawBody = body && (await readJson(request, maxBodySize));

    const results = await Promise.all([
      params && validate(params, await context.params, ""),
      query && validateQuery(query, new URL(request.url).searchParams, arrays),
      body && validate(body, rawBody, "body"),
    ]);
    const issues = results.flatMap((result) => result?.issues ?? []);
    if (issues.length > 0) throw ErrValidation.new({ issues: issues.slice(0, MAX_ISSUES) }, "The request is not valid");
    return { params: results[0]?.value, query: results[1]?.value, body: results[2]?.value };
  };
}

type Validated = { value?: unknown; issues?: Issue[] };

/** `root` is prepended to every path. A problem with the value as a whole has `root` as its path. */
async function validate(schema: Schema, value: unknown, root: "" | "body"): Promise<Validated> {
  const result = await schema["~standard"].validate(value);
  if (!result.issues) return { value: result.value };
  return {
    issues: result.issues.map((issue) => ({
      path: [...(root ? [root] : []), ...pathOf(issue)].join("."),
      message: issue.message,
    })),
  };
}

async function validateQuery(schema: Schema, search: URLSearchParams, arrays: readonly string[]): Promise<Validated> {
  // fromEntries defines own properties, so a query name like "__proto__" is harmless.
  const value: Record<string, unknown> = Object.fromEntries(
    [...new Set(search.keys())].map((name) => [name, arrays.includes(name) ? search.getAll(name) : search.get(name)]),
  );
  const missing = arrays.filter((name) => !search.has(name));
  const result = await validate(schema, value, "");
  if (!result.issues || missing.length === 0) return result;

  // An empty array sends no key at all. If the schema does not accept that, the caller sent `[]`.
  const rejected = missing.filter((name) => result.issues?.some(({ path }) => path === name || path.startsWith(`${name}.`)));
  if (rejected.length === 0) return result;
  return validate(schema, { ...value, ...Object.fromEntries(rejected.map((name) => [name, []])) }, "");
}

function pathOf(issue: StandardSchemaV1.Issue): string[] {
  return (issue.path ?? []).map((segment) => String(typeof segment === "object" ? segment.key : segment));
}
