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
/** Input of `params`, `query`, or `form`. A schema that accepts anything has no known names. */
type NamedInput<S> = [Extract<InputOf<S, {}>, object>] extends [never] ? {} : Extract<InputOf<S, {}>, object>;
type OutputOf<S> = S extends Schema ? StandardSchemaV1.InferOutput<S> : never;

/** Property names of every member of a union, without index signatures. */
type Names<T> = T extends unknown
  ? keyof { [K in keyof T as string extends K ? never : number extends K ? never : symbol extends K ? never : K]: 1 }
  : never;

/** Names whose input is, or may be, an array. */
type ArrayNames<T> = T extends unknown
  ? { [K in keyof T]-?: IsAny<T[K]> extends true ? never : Extract<T[K], readonly unknown[]> extends never ? never : K }[keyof T] &
      string
  : never;

/** Names allowed in `arrays`: those that accept an array, including names typed `unknown` or `any`. */
type ArrayCandidates<T> = T extends unknown
  ? { [K in keyof T]-?: unknown extends T[K] ? K : Extract<T[K], readonly unknown[]> extends never ? never : K }[keyof T] &
      string
  : never;

/** What the handler function receives. `params`, `query`, `body`, and `form` exist only with their schema. */
export type HandlerInput<P, Q, B, F = undefined> = {
  request: NextRequest;
  /** Status, headers, and cookies of the response. Ignored if the handler throws. */
  res: HandlerResponse;
} & (P extends Schema ? { params: OutputOf<P> } : unknown) &
  (Q extends Schema ? { query: OutputOf<Q> } : unknown) &
  (B extends Schema ? { body: OutputOf<B> } : unknown) &
  (F extends Schema ? { form: OutputOf<F> } : unknown);

/**
 * What a guard may return. `null`, `undefined`, and `boolean` are not allowed, because a guard must throw to
 * reject the request. Without a user, return `true`; a function outside of `defineGuard` needs the return
 * type `Promise<true>` for that.
 */
export type GuardResult = object | string | number | bigint | symbol | true;

/** A function for the `before` option, or for `defineGuard`. It throws to reject the request. */
export type GuardFunction<T = GuardResult> = (request: NextRequest, res: HandlerResponse) => Promise<T>;

/** A guard that returns its rejection, instead of throwing it, would let everyone pass. */
export type GuardCheck<T> =
  IsAny<T> extends true
    ? unknown
    : [Extract<T, Response | Error>] extends [never]
      ? unknown
      : { "Error: a guard must throw to reject the request, not return this": Extract<T, Response | Error> };

/** The options that `defineHandler`, `defineStream`, and `defineFile` have in common. */
export type RequestOptions<P, Q, B, F, A extends readonly string[], E extends readonly ErrorDefinition[]> = {
  /**
   * Checks who the caller is, before the input is read. Usually a function from `defineGuard`, which the
   * handler can call too, to get its result.
   */
  before?: GuardFunction;
  /** Schema of the dynamic route segments. A catch-all segment is a `string[]`. */
  params?: P;
  /** Schema of the query string. Every value arrives as a string, or as a `string[]` if listed in `arrays`. */
  query?: Q;
  /** Schema of the JSON body. */
  body?: B;
  /**
   * Schema of a multipart form, instead of `query` and `body`. A value arrives as a string or a `File`, or
   * as an array of them if listed in `arrays`. The whole form is read into memory. File names are untrusted.
   */
  form?: F;
  /** Names in `query` or `form` that hold an array. Required, because `?tag=a` looks the same as a single value. */
  arrays?: A;
  /** Domain errors that this handler throws. Any other error becomes `INTERNAL_SERVER_ERROR`. */
  errors?: E;
  /** Largest accepted body in bytes. Default: 1 MB (1048576) for `body`, 10 MB (10485760) for `form`. */
  maxBodySize?: number;
  /** Other origins that may send POST, PUT, PATCH, and DELETE, e.g. "https://admin.example.com". */
  trustedOrigins?: readonly string[];
};

export type HandlerOptions<
  P,
  Q,
  B,
  F,
  A extends readonly string[],
  E extends readonly ErrorDefinition[],
  R,
> = RequestOptions<P, Q, B, F, A, E> & {
  /** Must be a named function: its name is the name of the operation. */
  handler: (input: HandlerInput<P, Q, B, F>) => R;
};

/** What the generator function of `defineStream` receives. */
export type StreamInput<P, Q, B, F = undefined> = HandlerInput<P, Q, B, F> & {
  /** Fires when the client disconnects. Pass it to slow operations, so that the generator can stop early. */
  signal: AbortSignal;
};

export type StreamOptions<
  P,
  Q,
  B,
  F,
  A extends readonly string[],
  E extends readonly ErrorDefinition[],
  C,
> = RequestOptions<P, Q, B, F, A, E> & {
  /** Must be a named `async function*`: its name is the name of the operation. */
  handler: (input: StreamInput<P, Q, B, F>) => AsyncGenerator<C, void, undefined>;
};

export type FileBody = ReadableStream<Uint8Array> | Blob | ArrayBuffer | ArrayBufferView | string;

/** What the handler of `defineFile` returns. */
export type FileResult = {
  /** Name that the browser suggests for the file. */
  filename?: string;
  /** Default: "application/octet-stream". The type of a `Blob` is not used. */
  contentType?: string;
  /**
   * Read only as fast as the client receives it, and cancelled if the client disconnects. For a Node.js
   * stream, use `Readable.toWeb(stream) as ReadableStream<Uint8Array>`.
   */
  body: FileBody;
  /** Lets the browser show the file instead of saving it. Never use it for an untrusted file, which could run scripts. */
  inline?: boolean;
};

export type FileOptions<
  P,
  Q,
  B,
  F,
  A extends readonly string[],
  E extends readonly ErrorDefinition[],
> = RequestOptions<P, Q, B, F, A, E> & {
  /** Must be a named function: its name is the name of the operation. */
  handler: (input: HandlerInput<P, Q, B, F>) => FileResult | Promise<FileResult>;
};

/** JSON cannot represent these values, so a chunk must not be one. */
export type ChunkCheck<C> =
  IsAny<C> extends true
    ? unknown
    : [Extract<C, Omitted>] extends [never]
      ? unknown
      : { "Error: a chunk cannot be undefined, a function, or a symbol": Extract<C, Omitted> };

type NameCollision<P, Q, B, F> =
  | Extract<Names<NamedInput<P>>, Names<NamedInput<Q>> | Names<NamedInput<F>>>
  | (B extends Schema ? Extract<Names<NamedInput<P>> | Names<NamedInput<Q>>, "body"> : never);

/** `arrays` applies to `query` or `form`, which cannot be used together. */
type FieldsInput<Q, F> = NamedInput<F extends Schema ? F : Q>;

/** Adds an impossible property for each mistake, so the error message names the key. */
export type HandlerChecks<P, Q, B, F, A extends readonly string[]> = ([NameCollision<P, Q, B, F>] extends [never]
  ? unknown
  : { "Error: this name is used by more than one of params, query, form, and body": NameCollision<P, Q, B, F> }) &
  ([Exclude<ArrayNames<FieldsInput<Q, F>>, A[number]>] extends [never]
    ? unknown
    : { arrays: readonly ["Error: add this name to arrays", Exclude<ArrayNames<FieldsInput<Q, F>>, A[number]>] }) &
  ([Exclude<A[number], ArrayCandidates<FieldsInput<Q, F>>>] extends [never]
    ? unknown
    : {
        arrays: readonly [
          "Error: this is not an array in query or form",
          Exclude<A[number], ArrayCandidates<FieldsInput<Q, F>>>,
        ];
      }) &
  (F extends Schema
    ? [Q, B] extends [undefined, undefined]
      ? unknown
      : { "Error: form cannot be combined with query or body": never }
    : unknown);

type DataOf<D> = D extends ErrorDefinition<string, infer Data> ? Data : never;

/** The caller's view of a handler: schema inputs, and the result `O` as the client receives it. */
export type TypesOfHandler<P, Q, B, F, E extends readonly ErrorDefinition[], O> = {
  params: NamedInput<P>;
  query: NamedInput<Q>;
  form: NamedInput<F>;
  body: InputOf<B, undefined>;
  output: O;
  errors: { [D in E[number] as D["code"]]: DataOf<D> };
};

/**
 * A Next.js Route Handler. `T` and `Raw` exist only at the type level. `Raw` is what the handler returns, or one
 * chunk of a stream, before `Jsonify`, which loses the names of types. Only `next-go-bridge openapi` reads it.
 * It is wrapped, because an optional property would hide that it can be `undefined`.
 */
export type RouteHandler<T extends HandlerTypes, Raw = T["output"]> = ((
  request: NextRequest,
  context: { params: Promise<any> },
) => Promise<Response>) &
  TypedHandler<T> & { readonly __result?: { raw: Raw } };
