import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { NextRequest } from "next/server";
import type { HandlerTypes, TypedHandler } from "../codegen/ir";
import type { ErrorDefinition } from "./errors";
import type { HandlerResponse } from "./response";

// ---------------------------------------------------------------------------
// Jsonify
// ---------------------------------------------------------------------------

type IsAny<T> = 0 extends 1 & T ? true : false;

/** Values that JSON.stringify leaves out of an object and turns into null in an array. */
type Omitted = undefined | void | symbol | ((...args: any) => any) | (abstract new (...args: any) => any);

/**
 * The type of `T` after `JSON.parse(JSON.stringify(value))`: `Date` becomes `string`, a property that
 * may be `undefined` becomes optional, and methods disappear. `bigint` becomes `never`, because
 * JSON.stringify throws on it.
 */
export type Jsonify<T> =
  IsAny<T> extends true
    ? any
    : unknown extends T
      ? unknown
      : T extends { toJSON(...args: any): infer R }
        ? Jsonify<R>
        : T extends string | number | boolean | null
          ? T
          : T extends undefined | void
            ? undefined
            : T extends bigint | Omitted
              ? never
              : T extends readonly unknown[]
                ? JsonifyArray<T>
                : T extends ReadonlyMap<any, any> | ReadonlySet<any>
                  ? {}
                  : T extends object
                    ? JsonifyObject<T>
                    : never;

/** Mapping over an array resolves its elements at once, which never ends for a recursive type. */
type JsonifyArray<T extends readonly unknown[]> = T[number][] extends T
  ? T extends unknown[]
    ? JsonifyElement<T[number]>[]
    : readonly JsonifyElement<T[number]>[]
  : { [K in keyof T]: JsonifyElement<T[K]> };

type JsonifyElement<T> =
  IsAny<T> extends true
    ? any
    : unknown extends T
      ? unknown
      : Jsonify<Exclude<T, Omitted>> | (Extract<T, Omitted> extends never ? never : null);

type JsonifyObject<T> = Flatten<
  { [K in keyof T as KeyKind<T, K> extends "required" ? K : never]: Jsonify<T[K]> } & {
    [K in keyof T as KeyKind<T, K> extends "optional" ? K : never]?: Jsonify<Exclude<T[K], Omitted>>;
  }
>;

type KeyKind<T, K extends keyof T> = K extends symbol
  ? "omitted"
  : IsAny<T[K]> extends true
    ? OptionalOr<T, K, "required">
    : unknown extends T[K]
      ? OptionalOr<T, K, "required">
      : [T[K]] extends [never]
        ? "required"
        : [T[K]] extends [Omitted]
          ? "omitted"
          : [Extract<T[K], Omitted>] extends [never]
            ? OptionalOr<T, K, "required">
            : "optional";

/** `{}` is assignable to a type whose properties are all optional. */
type OptionalOr<T, K extends keyof T, Else> = {} extends Pick<T, K> ? (string extends K ? Else : "optional") : Else;

type Flatten<T> = { [K in keyof T]: T[K] };

// ---------------------------------------------------------------------------
// defineHandler
// ---------------------------------------------------------------------------

export type Schema = StandardSchemaV1;
type InputOf<S, Unused> = S extends Schema ? StandardSchemaV1.InferInput<S> : Unused;
/** Input of `params` or `query`. A schema that accepts anything has no known names. */
type NamedInput<S> = [Extract<InputOf<S, {}>, object>] extends [never] ? {} : Extract<InputOf<S, {}>, object>;
type OutputOf<S> = S extends Schema ? StandardSchemaV1.InferOutput<S> : never;

/** Property names of every member of a union, without index signatures. */
type Names<T> = T extends unknown
  ? keyof { [K in keyof T as string extends K ? never : number extends K ? never : symbol extends K ? never : K]: 1 }
  : never;

/** Query names whose input is, or may be, an array. */
type ArrayNames<T> = T extends unknown
  ? { [K in keyof T]-?: IsAny<T[K]> extends true ? never : Extract<T[K], readonly unknown[]> extends never ? never : K }[keyof T] &
      string
  : never;

/** Names allowed in `arrays`: those that accept an array, including names typed `unknown` or `any`. */
type ArrayCandidates<T> = T extends unknown
  ? { [K in keyof T]-?: unknown extends T[K] ? K : Extract<T[K], readonly unknown[]> extends never ? never : K }[keyof T] &
      string
  : never;

/** What the handler function receives. `params`, `query`, and `body` exist only with their schema. */
export type HandlerInput<P, Q, B> = {
  request: NextRequest;
  /** Status, headers, and cookies of the response. Ignored if the handler throws. */
  res: HandlerResponse;
} & (P extends Schema ? { params: OutputOf<P> } : unknown) &
  (Q extends Schema ? { query: OutputOf<Q> } : unknown) &
  (B extends Schema ? { body: OutputOf<B> } : unknown);

/** The options that `defineHandler` and `defineStream` have in common. */
export type RequestOptions<P, Q, B, A extends readonly string[], E extends readonly ErrorDefinition[]> = {
  /** Schema of the dynamic route segments. A catch-all segment is a `string[]`. */
  params?: P;
  /** Schema of the query string. Every value arrives as a string, or as a `string[]` if listed in `arrays`. */
  query?: Q;
  /** Schema of the JSON body. */
  body?: B;
  /** Query names that hold an array. Required, because `?tag=a` looks the same as a single value. */
  arrays?: A;
  /** Domain errors that this handler throws. Any other error becomes `INTERNAL_SERVER_ERROR`. */
  errors?: E;
  /** Largest accepted JSON body in bytes. Default: 1 MB (1048576). */
  maxBodySize?: number;
  /** Other origins that may send POST, PUT, PATCH, and DELETE, e.g. "https://admin.example.com". */
  trustedOrigins?: readonly string[];
};

export type HandlerOptions<
  P,
  Q,
  B,
  A extends readonly string[],
  E extends readonly ErrorDefinition[],
  R,
> = RequestOptions<P, Q, B, A, E> & {
  /** Must be a named function: its name is the name of the operation. */
  handler: (input: HandlerInput<P, Q, B>) => R;
};

/** What the generator function of `defineStream` receives. */
export type StreamInput<P, Q, B> = HandlerInput<P, Q, B> & {
  /** Fires when the client disconnects. Pass it to slow operations, so that the generator can stop early. */
  signal: AbortSignal;
};

export type StreamOptions<
  P,
  Q,
  B,
  A extends readonly string[],
  E extends readonly ErrorDefinition[],
  C,
> = RequestOptions<P, Q, B, A, E> & {
  /** Must be a named `async function*`: its name is the name of the operation. */
  handler: (input: StreamInput<P, Q, B>) => AsyncGenerator<C, void, undefined>;
};

/** JSON cannot represent these values, so a chunk must not be one. */
export type ChunkCheck<C> =
  IsAny<C> extends true
    ? unknown
    : [Extract<C, Omitted>] extends [never]
      ? unknown
      : { "Error: a chunk cannot be undefined, a function, or a symbol": Extract<C, Omitted> };

type NameCollision<P, Q, B> =
  | Extract<Names<NamedInput<P>>, Names<NamedInput<Q>>>
  | (B extends Schema ? Extract<Names<NamedInput<P>> | Names<NamedInput<Q>>, "body"> : never);

/** Adds an impossible property for each mistake, so the error message names the key. */
export type HandlerChecks<P, Q, B, A extends readonly string[]> = ([NameCollision<P, Q, B>] extends [never]
  ? unknown
  : { "Error: this name is used by more than one of params, query, and body": NameCollision<P, Q, B> }) &
  ([Exclude<ArrayNames<NamedInput<Q>>, A[number]>] extends [never]
    ? unknown
    : { arrays: readonly ["Error: add this query name to arrays", Exclude<ArrayNames<NamedInput<Q>>, A[number]>] }) &
  ([Exclude<A[number], ArrayCandidates<NamedInput<Q>>>] extends [never]
    ? unknown
    : { arrays: readonly ["Error: this is not an array in query", Exclude<A[number], ArrayCandidates<NamedInput<Q>>>] });

type DataOf<D> = D extends ErrorDefinition<string, infer Data> ? Data : never;

/** The caller's view of a handler: schema inputs, and the result as it arrives in JSON. */
export type TypesOfHandler<P, Q, B, E extends readonly ErrorDefinition[], R> = {
  params: NamedInput<P>;
  query: NamedInput<Q>;
  form: {};
  body: InputOf<B, undefined>;
  output: Jsonify<Awaited<R>>;
  errors: { [D in E[number] as D["code"]]: DataOf<D> };
};

/** A Next.js Route Handler. `T` exists only at the type level. */
export type RouteHandler<T extends HandlerTypes> = ((
  request: NextRequest,
  context: { params: Promise<any> },
) => Promise<Response>) &
  TypedHandler<T>;
