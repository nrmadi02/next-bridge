import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { HandlerTypes, Method, Operation, OperationKind } from "../codegen/ir";
import type { InputError } from "./check";
import type { BridgeError, BuiltInErrors, ValidationIssue } from "./errors";

export type CallOptions = {
  signal?: AbortSignal;
  headers?: HeadersInit;
};

/**
 * Caching requires `forward: false`. Otherwise a response made with one user's cookies could end up
 * in a cache that is shared with other users.
 */
export type ServerCallOptions = CallOptions &
  (
    | { forward?: true; cache?: "no-store"; next?: undefined }
    | {
        /** Do not read the incoming request, so the page can stay static. `Set-Cookie` is ignored. */
        forward: false;
        cache?: "no-store" | "force-cache";
        next?: { revalidate?: number | false; tags?: string[] };
      }
  );

export type SchemaOptions = {
  /** Returns the text to show for an issue. `undefined` keeps the original text, which is for developers. */
  message?: ((issue: ValidationIssue) => string | undefined) | undefined;
};

export type Result<Data, Error> = { ok: true; data: Data } | { ok: false; error: Error };

export type WithMeta<Data> = { data: Data; status: number; headers: Headers };

/** The result of a file operation. */
export type FileDownload = {
  blob: Blob;
  /** `undefined` if the server gave none. It is not checked, so do not use it as a path. */
  filename: string | undefined;
  contentType: string;
};

/**
 * The nested object of operations. `Options` is the type of the second argument of a call, and
 * `Validates` is whether the client has validators.
 */
export type Client<Api, Options, Validates extends boolean = false> = {
  [K in keyof Api]: Api[K] extends Operation<infer Kind, infer M, infer T>
    ? OperationClient<Kind, M, T, Options> & (Validates extends true ? ValidateMember<T> : unknown)
    : Client<Api[K], Options, Validates>;
};

type OperationClient<
  Kind extends OperationKind,
  M extends Method,
  T extends HandlerTypes,
  Options,
> = IsErrorMember<T> &
  TypesMember<T, Kind extends "file" ? FileDownload : T["output"]> &
  (Kind extends "json" ? CallMembers<T, T["output"], Options> & MetaMember<T, Options> : unknown) &
  (Kind extends "json" ? (M extends "GET" ? QueryMembers<T, Options> : MutationMember<T, Options>) : unknown) &
  (Kind extends "file" ? CallMembers<T, FileDownload, Options> : unknown) &
  (Kind extends "stream" ? StreamMember<T, Options> : M extends "GET" ? UrlMember<T> : unknown);

interface CallMembers<T extends HandlerTypes, Output, Options> {
  /** Throws a `BridgeError` if the operation fails. */
  (...args: [...InputArgs<T>, options?: Options]): Promise<Output>;
  /** Returns a `BridgeError` instead of throwing it. Cancellation and wrong usage still throw. */
  safe(
    ...args: [...InputArgs<T>, options?: Options]
  ): Promise<Result<Output, ErrorsOf<T["errors"]>>>;
}

interface MetaMember<T extends HandlerTypes, Options> {
  withMeta(...args: [...InputArgs<T>, options?: Options]): Promise<WithMeta<T["output"]>>;
}

interface QueryMembers<T extends HandlerTypes, Options> {
  /** For `useQuery` and the other functions of React Query. A response without content gives `null`. */
  queryOptions(...args: [...InputArgs<T>, options?: AdapterOptions<Options>]): {
    queryKey: OperationKey;
    queryFn: (context: { signal: AbortSignal }) => Promise<UndefinedToNull<T["output"]>>;
  };
  /** The key that `queryOptions` and `swr` use. Without input, it matches every input of the operation. */
  queryKey(input?: InputArgs<T>[0]): OperationKey;
  /** For SWR: `useSWR(...api.post.getById.swr("1"))`. */
  swr(
    ...args: [...InputArgs<T>, options?: AdapterOptions<Options>]
  ): [key: OperationKey, fetcher: () => Promise<T["output"]>];
}

interface MutationMember<T extends HandlerTypes, Options> {
  /** For `useMutation` of React Query. The variables are the input of the operation. */
  mutationOptions(options?: AdapterOptions<Options>): {
    mutationKey: OperationKey;
    mutationFn: (input: InputArgs<T>[0]) => Promise<T["output"]>;
  };
}

/** The ID of the operation, and its input as JSON values. */
type OperationKey = readonly [id: string, input?: unknown];

/** Distributive, because `Omit` would merge the union in `ServerCallOptions`. */
type AdapterOptions<Options> = Options extends unknown ? Omit<Options, "signal"> : never;

type UndefinedToNull<T> = unknown extends T ? T : undefined extends T ? Exclude<T, undefined> | null : T;

interface StreamMember<T extends HandlerTypes, Options> {
  /**
   * Use it with `for await`. The request is sent when the loop starts, and leaving the loop closes the
   * connection. Errors are thrown from the loop, after the chunks that came before. The result can be
   * iterated only once.
   */
  stream(...args: [...InputArgs<T>, options?: Options]): AsyncIterable<T["output"]>;
}

/** Empty for an operation without input. */
type ValidateMember<T extends HandlerTypes> = [keyof Input<T>] extends [never]
  ? unknown
  : {
      /**
       * Checks the input like a call does, but never sends it. Some rules are only known to the server,
       * so a call can still fail with a `VALIDATION_ERROR`. Wrong usage throws.
       */
      validate(...args: InputArgs<T>): Promise<Result<undefined, InputError>>;
      /**
       * The same check as a Standard Schema, for form libraries. The values of the form are the input of the
       * operation, and are not changed. It reports all issues at once, and a value that cannot be sent, such as
       * `NaN`, is an issue instead of a `TypeError`.
       */
      schema(options?: SchemaOptions): StandardSchemaV1<Input<T>>;
    };

interface IsErrorMember<T extends HandlerTypes> {
  /**
   * Whether this operation failed with `error`. Comparing `error.code` then narrows `error.data`. A newer server
   * may send other codes, so give a `switch` a `default`. With `code`, only the code is compared, so an error of
   * another operation matches too.
   */
  isError<Code extends ErrorCode<T["errors"]> = never>(
    error: unknown,
    code?: Code,
  ): error is [Code] extends [never] ? OwnError<T["errors"]> : ErrorsOf<T["errors"], Code>;
}

/**
 * Narrower than `ErrorsOf`. Otherwise, TypeScript would exclude the errors of every operation with the same
 * codes if `isError(error)` is false.
 */
type OwnError<E> = ErrorsOf<E> & { readonly operation: string };

/**
 * For the helper types. The property never exists at runtime. It has methods, because TypeScript compares those
 * loosely: whether one operation can stand in for another depends on the members that really exist.
 */
interface TypesMember<T extends HandlerTypes, Output> {
  readonly __types?: {
    input(input: Input<T>): void;
    output: Output;
    error<Code extends ErrorCode<T["errors"]>>(code: Code): ErrorsOf<T["errors"], Code>;
  };
}

type AnyOperation = { readonly __types?: { input(input: any): void; output: unknown; error(code: any): unknown } };
type TypesOfOperation<Op extends AnyOperation> = NonNullable<Op["__types"]>;
type InputOf<Op extends AnyOperation> = Parameters<TypesOfOperation<Op>["input"]>[0];
/** Distributive, because a union of inputs can have no key in common. */
type EmptyToUndefined<Input> = Input extends unknown ? ([keyof Input] extends [never] ? undefined : Input) : never;

/**
 * The input of an operation as an object, or `undefined` if it has none:
 * `InferInput<typeof api.posts.update>`.
 */
export type InferInput<Op extends AnyOperation> = EmptyToUndefined<InputOf<Op>>;

/** The data that an operation returns. For a stream, one chunk. */
export type InferOutput<Op extends AnyOperation> = TypesOfOperation<Op>["output"];

/** The errors of an operation, as `safe()` returns them and `isError(error)` recognizes them. */
export type InferError<Op extends AnyOperation> = ReturnType<TypesOfOperation<Op>["error"]>;

interface UrlMember<T extends HandlerTypes> {
  /** Relative URL, including `basePath` and the query. */
  url(...args: InputArgs<T>): string;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

type ErrorCode<E> = (keyof E & string) | keyof BuiltInErrors;

/** A union with one member per code, so comparing `code` narrows `data`. */
type ErrorsOf<E, Code extends ErrorCode<E> = ErrorCode<E>> = Code extends unknown
  ? BridgeError<
      Code,
      | (Code extends keyof E ? E[Code] : never)
      | (Code extends keyof BuiltInErrors ? BuiltInErrors[Code] : never)
    >
  : never;

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

type InputArgs<T extends HandlerTypes> = [keyof Input<T>] extends [never]
  ? [input?: undefined]
  : {} extends Input<T>
    ? [input?: Input<T>]
    : [input: Input<T> | ShortInput<T>];

type Input<T extends HandlerTypes> = Simplify<
  T["params"] & T["query"] & T["form"] & BodyInput<T["body"]>
>;

/** `any` and `unknown` include `undefined`, but do not mean that the body is optional. */
type BodyInput<Body> = unknown extends Body
  ? { body: Body }
  : [Body] extends [undefined]
    ? {}
    : undefined extends Body
      ? { body?: Body }
      : { body: Body };

/** The value of the only path param, if it is not a catch-all and nothing else is required. */
type ShortInput<T extends HandlerTypes> = {} extends T["query"] &
  T["form"] &
  BodyInput<T["body"]>
  ? [keyof T["params"]] extends [never]
    ? never
    : IsUnion<keyof T["params"]> extends true
      ? never
      : ShortValue<T["params"][keyof T["params"]]>
  : never;

type Scalar = string | number | boolean | bigint;
type ShortValue<Value> = unknown extends Value ? Scalar : Extract<Value, Scalar>;

type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never;
type Simplify<T> = { [K in keyof T]: T[K] } & {};
