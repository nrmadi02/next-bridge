import { forbidden, notFound, redirect, unauthorized } from "next/navigation";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { errorResponse } from "../../src/server/errors";
import {
  type ErrorDefinition,
  defineError,
  defineHandler,
  ErrBadRequest,
  ErrConflict,
  ErrForbidden,
  ErrNotFound,
  ErrTooManyRequests,
  ErrUnauthorized,
} from "../../src/server/index";
import { call } from "./call";

const ErrStock = defineError<{ available: number }>()("INSUFFICIENT_STOCK", 409);
const ErrLocked = defineError("LOCKED", 423);

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function throwing(error: unknown, errors: readonly ErrorDefinition[] = []) {
  return call(
    defineHandler({
      errors,
      handler: async function fail() {
        throw error;
      },
    }),
  );
}

test("a definition has the code and status, and its errors are real errors", () => {
  const error = ErrStock.new({ available: 2 }, "Not enough stock");
  expect(ErrStock).toMatchObject({ code: "INSUFFICIENT_STOCK", status: 409 });
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({ code: "INSUFFICIENT_STOCK", status: 409, data: { available: 2 }, message: "Not enough stock" });
  expect(error.stack).toContain("errors.test.ts");
});

test("the status must be an error status", () => {
  expect(() => defineError("OK", 200)).toThrow(RangeError);
  expect(() => defineError<string>()("REDIRECT", 302)).toThrow(RangeError);
});

test("a registered error is recognized by code and status", async () => {
  expect((await throwing(defineError("LOCKED", 423).new("Locked"), [ErrLocked])).status).toBe(423);
  expect((await throwing(defineError("LOCKED", 409).new("Locked"), [ErrLocked])).status).toBe(500);
});

test("a registered error keeps its status, code, message, and data", async () => {
  const response = await throwing(ErrStock.new({ available: 2 }, "Not enough stock"), [ErrLocked, ErrStock]);
  expect(response.status).toBe(409);
  expect(response.headers.get("content-type")).toBe("application/json");
  expect(await response.json()).toEqual({ code: "INSUFFICIENT_STOCK", message: "Not enough stock", data: { available: 2 } });
  expect(log).not.toHaveBeenCalled();
});

test("an error without data has no data property", async () => {
  const response = await throwing(ErrLocked.new("Locked"), [ErrLocked]);
  expect(response.status).toBe(423);
  expect(await response.text()).toBe('{"code":"LOCKED","message":"Locked"}');
});

test("built-in errors need no registration", async () => {
  const all = [
    [ErrBadRequest, "BAD_REQUEST", 400],
    [ErrUnauthorized, "UNAUTHORIZED", 401],
    [ErrForbidden, "FORBIDDEN", 403],
    [ErrNotFound, "NOT_FOUND", 404],
    [ErrConflict, "CONFLICT", 409],
    [ErrTooManyRequests, "TOO_MANY_REQUESTS", 429],
  ] as const;
  for (const [definition, code, status] of all) {
    const response = await throwing(definition.new("Because"));
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ code, message: "Because" });
  }
});

test("an unregistered domain error becomes INTERNAL_SERVER_ERROR", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const response = await throwing(ErrLocked.new("Locked"), [ErrStock]);
  expect(response.status).toBe(500);
  const body = await response.json();
  expect(body.code).toBe("INTERNAL_SERVER_ERROR");
  expect(body.message).toContain('"LOCKED" is not listed');
  expect(log).toHaveBeenCalledOnce();
});

test.each([new Error("db password is hunter2"), "db password is hunter2"])(
  "an unknown error is logged, and shown only in development",
  async (error) => {
    vi.stubEnv("NODE_ENV", "development");
    const development = await throwing(error);
    expect(development.status).toBe(500);
    expect(await development.json()).toEqual({ code: "INTERNAL_SERVER_ERROR", message: "db password is hunter2" });

    vi.stubEnv("NODE_ENV", "production");
    const production = await throwing(error);
    expect(production.status).toBe(500);
    expect(await production.json()).toEqual({ code: "INTERNAL_SERVER_ERROR", message: "Internal server error" });

    expect(log).toHaveBeenCalledTimes(2);
    expect(log.mock.calls[1]).toContain(error);
  },
);

test.each(["production", "test", undefined])("an unregistered domain error is hidden if NODE_ENV is %s", async (env) => {
  vi.stubEnv("NODE_ENV", env);
  const response = await throwing(ErrStock.new({ available: 2 }, "secret"));
  expect(await response.text()).toBe('{"code":"INTERNAL_SERVER_ERROR","message":"Internal server error"}');
});

test("data that JSON cannot represent becomes INTERNAL_SERVER_ERROR", async () => {
  const ErrBig = defineError<{ n: bigint }>()("BIG", 409);
  const response = errorResponse(ErrBig.new({ n: 1n }, "big"), [ErrBig], new NextRequest("http://app.test/api/x"));
  expect(response.status).toBe(500);
  expect((await response.json()).code).toBe("INTERNAL_SERVER_ERROR");
});

// The errors come from Next.js itself, so these tests fail if it changes how it marks them.
test.each([
  ["notFound", notFound, 404, "NOT_FOUND"],
  ["forbidden", forbidden, 403, "FORBIDDEN"],
  ["unauthorized", unauthorized, 401, "UNAUTHORIZED"],
])("%s() from next/navigation becomes a readable error", async (_name, fn, status, code) => {
  vi.stubEnv("__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS", "1");
  const response = await call(
    defineHandler({
      handler: async function interrupted() {
        fn();
      },
    }),
  );
  expect(response.status).toBe(status);
  expect((await response.json()).code).toBe(code);
  expect(log).not.toHaveBeenCalled();
});

test("redirect() is passed on to Next.js", async () => {
  const handler = defineHandler({
    handler: async function go() {
      redirect("/login");
    },
  });
  await expect(call(handler)).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT") });
  expect(log).not.toHaveBeenCalled();
});

test("errors that stop a prerender are passed on to Next.js", async () => {
  const { DynamicServerError } = await import("next/dist/client/components/hooks-server-context.js");
  const { makeDynamicHangingPromise } = await import("next/dist/server/dynamic-rendering-utils.js");
  const { BailoutToCSRError } = await import("next/dist/shared/lib/lazy-dynamic/bailout-to-csr.js");
  const controller = new AbortController();
  const hanging = makeDynamicHangingPromise(controller.signal, "/api/x", "`headers()`").catch((error: unknown) => error);
  controller.abort();
  const errors = [
    new DynamicServerError("cookies"),
    new BailoutToCSRError("x"),
    await hanging,
    Object.assign(new Error("x"), { digest: "NEXT_PRERENDER_INTERRUPTED" }),
    new Error("wrapped", { cause: new DynamicServerError("cookies") }),
  ];
  for (const error of errors) await expect(throwing(error)).rejects.toBe(error);
  expect(log).not.toHaveBeenCalled();
});

test("an ordinary digest, which Next.js adds to any error, is not control flow", async () => {
  const response = await throwing(Object.assign(new Error("boom"), { digest: "1234567890" }));
  expect(response.status).toBe(500);
});

test("an unregistered error with a built-in code does not pass as the built-in error", async () => {
  const own = defineError<{ secret: string }>()("NOT_FOUND", 404);
  expect((await throwing(own.new({ secret: "x" }, "mine"))).status).toBe(500);
  expect((await throwing(own.new({ secret: "x" }, "mine"), [own])).status).toBe(404);
});
