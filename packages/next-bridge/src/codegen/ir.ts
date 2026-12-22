/**
 * The contract between the scanners, validation, emitter, and client.
 * This file contains types only, so importing it never adds runtime code.
 *
 * Conventions:
 * - All paths are POSIX paths relative to the app root (the folder with next.config).
 *   Folders outside the app root start with "../".
 * - Lines are 1-based.
 * - Lists are never null: an empty list is `[]`.
 */

// ---------------------------------------------------------------------------
// Scanner output
// ---------------------------------------------------------------------------

/** Output of both scanners. */
export type ScanResult = {
  version: 1;
  routes: RouteIR[];
  /** Named Go types, keyed by `TypeId`. Always `{}` for the TS scanner. */
  types: Record<TypeId, TypeDef>;
  diagnostics: Diagnostic[];
  /**
   * Folders of local Go packages imported by route files, directly or indirectly. Sorted.
   * Always `[]` for the TS scanner, because TypeScript follows imports by itself.
   */
  watch: string[];
};

export type Runtime = "go" | "ts";
export type OperationKind = "json" | "stream" | "file";
export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** One operation: one exported HTTP method in one route file. */
export type RouteIR = {
  runtime: Runtime;
  kind: OperationKind;
  method: Method;
  /** URL pattern without route groups: "/api/post/[id]". */
  path: string;
  /**
   * Static segments after `api`, in camelCase: ["post"]. A run of characters other than
   * letters, digits, "_" and "$" is removed and the next letter is uppercased.
   * Both scanners must agree; see test/fixtures/ir/route-paths.json.
   */
  namespace: string[];
  /** Name of the handler function: "getById". */
  name: string;
  /** Dynamic segments, in URL order. */
  params: RouteParam[];
  /** "form" if both are present, which is reported as `query-with-form`. */
  input: "none" | "query" | "form";
  body: boolean;
  /** The exported HTTP function: `func GET(` in Go, `export const GET` in TS. */
  source: SourceLocation;
  /** Present if and only if `runtime` is "go". `response` is one chunk if `kind` is "stream". */
  go?: { request: TypeRef; response: TypeRef; errors: ErrorIR[] };
  /** Present if and only if `runtime` is "ts". A missing key means the option is not used. */
  ts?: { schemas: Partial<Record<"params" | "query" | "body" | "form", SchemaImport>> };
};

export type RouteParam = { name: string; catchAll: false | "required" | "optional" };

export type SourceLocation = { file: string; line: number };

// ---------------------------------------------------------------------------
// Go types
// ---------------------------------------------------------------------------

/**
 * `<package>.<Name>`, plus `[<type args>]` for an instantiated generic. Type arguments use the
 * same notation. Treat it as an opaque key; use `TypeDef` for its parts.
 *
 * Route packages have no usable import path (Go reports "command-line-arguments"), so `<package>`
 * is the module path plus the folder: "example.com/app/app/api/post/[id].UpdateReq".
 */
export type TypeId = string;

/**
 * A named Go type. Every named type is listed here and referenced by id, which is what makes
 * recursion possible. Exceptions, which are described directly by a `TypeRef`:
 * types with their own kind (time, text, bytes, unknown, empty, upload, file) and the request type.
 */
export type TypeDef = {
  /** Without package or type arguments: "Page". Not unique; the emitter resolves collisions. */
  name: string;
  package: string;
  /** Only for instantiated generics. */
  typeArgs?: TypeRef[];
  type: TypeRef;
};

/**
 * What a Go type looks like in JSON. The kind is the same in both directions. What differs between
 * request and response is whether a field may be missing or null; see `Presence`.
 */
export type TypeRef =
  | { kind: "string" }
  | { kind: "boolean" }
  /** TS `number`. `format` gives the range. */
  | { kind: "integer"; format: IntegerFormat }
  /** TS `number`. */
  | { kind: "float"; format: "float32" | "float64" }
  /** `time.Time`. TS `string` (RFC 3339). */
  | { kind: "time" }
  /** `[]byte`. TS `string` (base64). */
  | { kind: "bytes" }
  /** `encoding.TextMarshaler` or `encoding.TextUnmarshaler`. TS `string`. */
  | { kind: "text" }
  /** `any`, `json.RawMessage`, and types with custom JSON methods. TS `unknown`. */
  | { kind: "unknown" }
  /** TS union of string literals, from `oneof` or from the constants of a named string type. */
  | { kind: "enum"; values: string[] }
  /** Slice, or array if `length` is set. A nil slice is sent as `[]`. */
  | { kind: "array"; items: TypeRef; length?: number }
  /** `map[string]T`. A nil map is sent as `{}`. */
  | { kind: "map"; values: TypeRef }
  /** Pointer outside a field, e.g. in `[]*T` or as the response. TS `T | null` in both directions. */
  | { kind: "nullable"; type: TypeRef }
  /** Embedded structs are already merged. Inline only for anonymous structs. */
  | { kind: "struct"; fields: StructField[] }
  | { kind: "ref"; id: TypeId }
  /** `bridge.Empty`: no input, 204, or an error without data. Never a chunk of a stream. */
  | { kind: "empty" }
  /** Only as `RouteIR.go.request`, which is always "request" or "empty". */
  | RequestType
  /** `*bridge.Upload`, only in `RequestType.form`, directly or as the items of an array. TS `File | Blob`. */
  | { kind: "upload" }
  /** `bridge.FileResult`, only as `RouteIR.go.response` if `RouteIR.kind` is "file". TS `Blob`. */
  | { kind: "file" };

export type IntegerFormat =
  | "int"
  | "int8"
  | "int16"
  | "int32"
  | "int64"
  | "uint"
  | "uint8"
  | "uint16"
  | "uint32"
  | "uint64";

/** The request struct, split by where each field comes from. */
export type RequestType = {
  kind: "request";
  /** Same names and order as `RouteIR.params`. */
  path: InputField[];
  query: InputField[];
  form: InputField[];
  /** The `Body` field, named "body". Null if and only if `RouteIR.body` is false. */
  body: InputField | null;
};

export type InputField = {
  /** Name on the wire, from the `json`, `path`, `query`, or `form` tag. */
  name: string;
  /**
   * Type without its outer pointer. `oneof` on a string is already applied, including below
   * `dive`, and takes precedence over the constants of a named type.
   */
  type: TypeRef;
  /**
   * The Go field is a pointer. Needed besides `request` because `omitempty` in a `validate` tag
   * skips a zero value but not a pointer to a zero value.
   */
  pointer: boolean;
  /** `json:",string"`: the value is sent as a JSON string, so its TS type is `string`. */
  quoted?: true;
  request: Presence;
  /** Rules in tag order. `[]` without a tag. */
  validate: ValidateRule[];
};

export type StructField = InputField & { response: Presence };

/**
 * Computed by the scanner, so consumers never interpret `omitempty` or `omitzero` themselves.
 * `optional` is TS `name?:`, `nullable` is TS `| null`.
 *
 * | Go field                           | request             | response            |
 * |------------------------------------|---------------------|---------------------|
 * | T                                  |                     |                     |
 * | *T                                 | optional + nullable | nullable            |
 * | *T with omitempty or omitzero      | optional + nullable | optional            |
 * | T with omitempty                   | optional            | optional            |
 * | struct or time.Time with omitempty | optional            |                     |
 * | T with omitzero                    | optional            | optional            |
 * | field promoted from embedded *T    | also optional       | also optional       |
 *
 * Path, query, and form values cannot be null, so they are never nullable. The path field of an
 * optional catch-all is optional. A `*bridge.Upload` is only optional with omitempty or omitzero.
 */
export type Presence = { optional: boolean; nullable: boolean };

/**
 * One comma-separated part of a `validate` tag. "dive", "keys", "endkeys", and "omitempty" are
 * ordinary rules, so position matters. `min=3|len=0` becomes `anyOf`. `param` is the text after "="
 * with 0x2C and 0x7C decoded; it is absent if there is no "=".
 */
export type ValidateRule = NamedRule | { anyOf: NamedRule[] };
export type NamedRule = { rule: string; param?: string };

/** A domain error registered with `bridge.WithErrors`. TS errors are read from the handler type. */
export type ErrorIR = {
  code: string;
  status: number;
  /** "empty" if the error has no data. */
  data: TypeRef;
  /** The `bridge.DefineError` call. */
  source: SourceLocation;
};

// ---------------------------------------------------------------------------
// TS schemas
// ---------------------------------------------------------------------------

/** Where a schema option of a TS handler comes from. Purely syntactic; nothing is resolved. */
export type SchemaImport =
  /** Written in the route file. `line` is where the option's value starts. */
  | { from: "inline"; line: number }
  /**
   * `import { user as u } from "./schema"` with `body: u.update` gives
   * `{ specifier: "./schema", export: "user", members: ["update"] }`.
   * A default import has export "default". With `import * as s`, the first member is the export.
   */
  | { from: "import"; specifier: string; export: string; members: string[]; line: number };

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------

export type Diagnostic = {
  severity: "error" | "warning" | "info";
  code: DiagnosticCode;
  message: string;
  /** How to fix it. */
  hint: string;
  file: string;
  line: number;
};

/** Stable codes. The numbers refer to section 4.2 of the design. */
export type DiagnosticCode =
  // Errors reported by src/codegen/validate.ts for both runtimes
  | "duplicate-operation" // 1
  | "operation-namespace-conflict" // 2
  | "segment-collision" // 3
  | "reserved-name" // 4
  // Errors reported by the Go scanner for Go, and by validate.ts for TS where it applies
  | "path-param-mismatch" // 5
  | "duplicate-input-name" // 6
  | "query-with-form" // 7
  | "body-not-allowed" // 8
  // Errors reported by the Go scanner
  | "unsupported-type" // 9
  | "unknown-validate-rule" // 10
  | "invalid-validate-method" // 11
  /** The code, status, or data type of an error cannot be determined statically. */
  | "unresolved-error"
  // Errors reported by both scanners
  | "anonymous-handler"
  /** The SDK is used in a shape that is not supported, e.g. two `bridge.Handle` calls. */
  | "invalid-handler"
  /** The file does not parse or type-check. */
  | "invalid-source"
  // Warnings
  | "int64-precision"
  | "custom-json-marshaler"
  | "enum-without-oneof"
  | "validate-without-omitempty"
  /** A request field without a `path`, `query`, or `form` tag that is not `Body`. */
  | "untagged-request-field"
  // Info, reported from stage 5 on
  | "inline-schema";

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

/**
 * Values taken from the resolved Next config. `withNextBridge` has the config object and passes
 * them on. `next-go-bridge gen` runs without Next, so it calls `loadConfig` from "next/dist/server/config".
 */
export type NextOptions = {
  /** "" if not set, otherwise "/docs". */
  basePath: string;
  trailingSlash: boolean;
};

/**
 * Runtime data for the client. It ends up in the browser bundle, so it has no file names, runtime,
 * or Go types. `Api` exists only at the type level.
 */
export type Manifest<Api = unknown> = NextOptions & {
  version: 1;
  /** Keyed by `[...namespace, name].join(".")`: "post.getById". Neither part can contain a dot. */
  operations: Record<string, ManifestOperation>;
  readonly __api?: Api;
};

/**
 * How the client splits an input object: a key named like a param goes to the path, "body" goes to
 * the body if `body` is true, and the rest goes to `input`. The short form `op("123")` applies when
 * there is exactly one param and it is not a catch-all.
 */
export type ManifestOperation = {
  kind: OperationKind;
  method: Method;
  /**
   * URL path split at "/". A string is a static folder name, not yet encoded. An object is a param.
   * "/api/post/[id]" is ["api", "post", { name: "id", catchAll: false }].
   */
  segments: (string | RouteParam)[];
  input: "none" | "query" | "form";
  body: boolean;
};

/** An operation as passed to a `Transport`. `id` is its key in `Manifest.operations`. */
export type OpMeta = ManifestOperation & { id: string };

/** HTTP and direct calls use the same shape. */
export type Transport = (op: OpMeta, request: Request) => Promise<Response>;

// ---------------------------------------------------------------------------
// Type-level contract: server SDK -> emitter -> client
// ---------------------------------------------------------------------------

/**
 * The types of one handler, as seen by the caller. `params`, `query`, and `form` are `{}` if unused.
 * `body` is `undefined` if unused, and includes `undefined` if it is optional. `output` is the JSON
 * result, one chunk of a stream, or `Blob` for a file. `errors` maps domain error codes to their data; built-in codes are
 * added by the client.
 */
export type HandlerTypes = {
  params: object;
  query: object;
  form: object;
  body: unknown;
  output: unknown;
  errors: object;
};

/** Implemented by the results of `defineHandler`, `defineStream`, and `defineFile`. The property never exists at runtime. */
export type TypedHandler<T extends HandlerTypes = HandlerTypes> = { readonly __types?: T };

/** `TypesOf<typeof import("../../app/api/post/[id]/route")["PATCH"]>` */
export type TypesOf<H> = H extends TypedHandler<infer T> ? T : never;

/**
 * A leaf of `Api`, the nested interface in the generated types.d.ts:
 * `interface Api { post: { getById: Operation<"json", "GET", { params: { id: string }; ... }> } }`.
 */
export type Operation<K extends OperationKind, M extends Method, T extends HandlerTypes> = {
  kind: K;
  method: M;
  types: T;
};
