import type { NextRequest } from "next/server";
import { issuesOf, validate, validateFields } from "../schema";
import { type ErrorDefinition, ErrValidation, errorResponse } from "./errors";
import { readForm } from "./form";
import { runGuard, startCall } from "./define-guard";
import { assertOrigin, checkOrigin, readJson } from "./guard";
import { createResponse, type HandlerResponse } from "./response";
import type {
  HandlerChecks,
  HandlerInput,
  HandlerOptions,
  Jsonify,
  RequestOptions,
  RouteHandler,
  Schema,
  TypesOfHandler,
} from "./types";

const DEFAULT_MAX_JSON_SIZE = 1024 * 1024;
const DEFAULT_MAX_FORM_SIZE = 10 * 1024 * 1024;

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
  F extends Schema | undefined = undefined,
  const A extends readonly string[] = [],
  const E extends readonly ErrorDefinition[] = [],
  R = unknown,
>(
  options: HandlerOptions<P, Q, B, F, A, E, R> & HandlerChecks<P, Q, B, F, A>,
): RouteHandler<TypesOfHandler<P, Q, B, F, E, Jsonify<Awaited<R>>>, Awaited<R>> {
  const { handler, errors = [] } = options as HandlerOptions<P, Q, B, F, A, E, R>;
  const readInput = inputReader(options);

  return async (request: NextRequest, context: { params: Promise<any> }) => {
    try {
      const { res, toResponse } = createResponse();
      const input = await readInput(request, context, res);
      return toResponse(await handler({ request, res, ...input } as unknown as HandlerInput<P, Q, B, F>));
    } catch (error) {
      return errorResponse(error, errors, request);
    }
  };
}

type AnyRequestOptions = RequestOptions<
  Schema | undefined,
  Schema | undefined,
  Schema | undefined,
  Schema | undefined,
  readonly string[],
  readonly ErrorDefinition[]
>;
type Input = { params: unknown; query: unknown; body: unknown; form: unknown };

/** Checks the options now, and returns the function that checks a request, runs the guard, and reads the input. */
export function inputReader(
  options: AnyRequestOptions,
): (request: NextRequest, context: { params: Promise<any> }, res: HandlerResponse) => Promise<Input> {
  const { before, params, query, body, form, arrays = [], trustedOrigins = [] } = options;
  const { maxBodySize = form ? DEFAULT_MAX_FORM_SIZE : DEFAULT_MAX_JSON_SIZE } = options;
  if (form && (query || body)) throw new TypeError(`"form" cannot be combined with "${query ? "query" : "body"}"`);
  // A circular import can make it undefined. Without this check, the route would have no guard.
  if ("before" in options && typeof before !== "function") {
    throw new TypeError(`"before" must be a function, not ${before}. Is there a circular import?`);
  }
  trustedOrigins.forEach(assertOrigin);
  // NaN, for example from a missing environment variable, would turn the limit off.
  if (!Number.isFinite(maxBodySize) || maxBodySize <= 0) {
    throw new RangeError(`maxBodySize must be a positive number of bytes, not ${maxBodySize}`);
  }

  return async (request, context, res) => {
    startCall(request, res);
    checkOrigin(request, trustedOrigins);
    if (before) await runGuard(before, request, res);
    // Read before anything is validated: a body that cannot be used at all is reported on its own.
    const rawBody = body && (await readJson(request, maxBodySize));
    const rawForm = form && (await readForm(request, maxBodySize));

    const results = await Promise.all([
      params && validate(params, await context.params, ""),
      query && validateFields(query, new URL(request.url).searchParams, arrays),
      body && validate(body, rawBody, "body"),
      form && validateFields(form, rawForm!, arrays),
    ]);
    const issues = issuesOf(results);
    if (issues.length > 0) throw ErrValidation.new({ issues }, "The input is not valid");
    const [paramsResult, queryResult, bodyResult, formResult] = results;
    return { params: paramsResult?.value, query: queryResult?.value, body: bodyResult?.value, form: formResult?.value };
  };
}
