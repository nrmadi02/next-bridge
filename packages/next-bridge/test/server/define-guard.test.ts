import { setTimeout as sleep } from "node:timers/promises";
import { redirect, unauthorized } from "next/navigation";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  defineError,
  defineFile,
  defineGuard,
  defineHandler,
  defineStream,
  ErrForbidden,
  type ErrorDefinition,
  ErrUnauthorized,
  type GuardFunction,
} from "../../src/server/index";
import { call, json } from "./call";

let log: ReturnType<typeof vi.spyOn>;
const unhandled: unknown[] = [];
const onUnhandled = (error: unknown) => unhandled.push(error);
beforeEach(() => {
  log = vi.spyOn(console, "error").mockImplementation(() => {});
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
});
afterEach(async () => {
  await sleep(1);
  process.off("unhandledRejection", onUnhandled);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  expect(unhandled).toEqual([]);
});

type Run = (request: NextRequest) => unknown;
type Options = { before?: GuardFunction; run?: Run; errors?: ErrorDefinition[]; trustedOrigins?: string[] };
const body = z.object({ title: z.string() });
const form = z.object({ file: z.file() });

/** The three builders, with a handler that calls `run` and then sends the result. */
const builders = {
  defineHandler: ({ run, ...options }: Options) =>
    defineHandler({
      ...options,
      body,
      handler: async function create({ request }) {
        return { ran: (await run?.(request)) ?? true };
      },
    }),
  defineStream: ({ run, ...options }: Options) =>
    defineStream({
      ...options,
      body,
      handler: async function* create({ request }) {
        yield { ran: (await run?.(request)) ?? true };
      },
    }),
  defineFile: ({ run, ...options }: Options) =>
    defineFile({
      ...options,
      body,
      handler: async function create({ request }) {
        return { body: JSON.stringify({ ran: (await run?.(request)) ?? true }) };
      },
    }),
};

const valid = json({ title: "a" });
const withCookie = { ...valid, headers: { ...valid.headers, cookie: "session=ada" } };

/** Counts how often it looks up the session. */
function sessionGuard() {
  const lookup = vi.fn(async (session: string | undefined) => (session ? { name: session } : null));
  const requireUser = defineGuard(async (request) => {
    const user = await lookup(request.cookies.get("session")?.value);
    if (!user) throw ErrUnauthorized.new("Sign in first");
    return user;
  });
  return { lookup, requireUser };
}

describe.each(Object.entries(builders))("%s", (_name, build) => {
  test("the guard runs after the origin check and before the input is read", async () => {
    const run = vi.fn();
    const { lookup, requireUser } = sessionGuard();
    const handler = build({ before: requireUser, run });

    const invalid = await call(handler, json({ title: 1 }));
    expect(invalid.status).toBe(401);
    expect(await invalid.json()).toEqual({ code: "UNAUTHORIZED", message: "Sign in first" });
    expect((await call(handler, json("{"))).status).toBe(401);
    expect((await call(handler, { method: "POST", body: "a" })).status).toBe(401);
    expect((await call(handler, { ...withCookie, body: '{"title":1}' })).status).toBe(400);
    expect(run).not.toHaveBeenCalled();

    lookup.mockClear();
    const headers = { ...withCookie.headers, origin: "https://evil.test", "sec-fetch-site": "cross-site" };
    expect((await call(handler, { ...withCookie, headers })).status).toBe(403);
    expect(lookup).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  test("the body is not read if the guard rejects", async () => {
    const pull = vi.fn((controller: ReadableStreamDefaultController) => controller.enqueue(new Uint8Array(1024)));
    const request = new NextRequest("http://app.test/api/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: new ReadableStream({ pull }, { highWaterMark: 0 }),
      duplex: "half",
    } as ConstructorParameters<typeof NextRequest>[1]);
    const response = await build({ before: sessionGuard().requireUser })(request, { params: Promise.resolve({}) });
    expect(response.status).toBe(401);
    expect(request.bodyUsed).toBe(false);
    expect(pull).not.toHaveBeenCalled();
  });

  test("the handler gets the same result without another lookup", async () => {
    const { lookup, requireUser } = sessionGuard();
    const results: unknown[] = [];
    const handler = build({
      before: requireUser,
      run: async (request) => {
        results.push(await requireUser(request), ...(await Promise.all(Array.from({ length: 20 }, () => requireUser(request)))));
      },
    });
    expect((await call(handler, withCookie)).status).toBe(200);
    expect(lookup).toHaveBeenCalledOnce();
    expect(results).toHaveLength(21);
    expect(new Set(results)).toEqual(new Set([{ name: "ada" }]));
  });

  test("a guard that is only called in the handler still rejects", async () => {
    const { lookup, requireUser } = sessionGuard();
    const handler = build({ run: (request) => Promise.all([requireUser(request), requireUser(request)]) });
    expect((await call(handler, valid)).status).toBe(401);
    expect(lookup).toHaveBeenCalledOnce();
  });

  test("a result is never used for another request", async () => {
    const { lookup, requireUser } = sessionGuard();
    const handler = build({ before: requireUser, run: async (request) => (await requireUser(request)).name });
    const names = ["ada", "bob", "", "cy"];
    const responses = await Promise.all(
      names.map((name) => call(handler, { ...valid, headers: { ...valid.headers, cookie: `session=${name}` } })),
    );
    expect(responses.map(({ status }) => status)).toEqual([200, 200, 401, 200]);
    for (const [index, name] of names.entries()) if (name) expect(await responses[index]!.text()).toContain(`{"ran":"${name}"}`);
    expect(lookup).toHaveBeenCalledTimes(4);
  });

  test.each([undefined, null, false, 0, ""])("the empty result %j is an internal error", async (empty) => {
    const run = vi.fn();
    const guard = (async () => empty) as unknown as GuardFunction;
    const handlers = [build({ before: guard, run }), build({ before: defineGuard(guard), run })];
    for (const handler of handlers) {
      log.mockClear();
      const response = await call(handler, valid);
      expect(response.status).toBe(500);
      expect((await response.json()).message).toBe("Internal server error");
      expect(log).toHaveBeenCalledOnce();
      expect(log.mock.calls[0]![0]).toContain("guard");
    }
    expect(run).not.toHaveBeenCalled();
    expect((await call(build({ run: defineGuard(guard) as Run }), valid)).status).toBe(500);
  });

  test.each([
    ["a Response", () => Response.json({}, { status: 401 })],
    ["a domain error", () => ErrUnauthorized.new("Sign in first")],
  ])("%s that is returned instead of thrown is an internal error", async (_what, rejection) => {
    const run = vi.fn();
    const guard = (async () => rejection()) as GuardFunction;
    for (const handler of [build({ before: guard, run }), build({ before: defineGuard(guard), run })]) {
      expect((await call(handler, valid)).status).toBe(500);
    }
    expect(run).not.toHaveBeenCalled();
    expect((await call(build({ run: defineGuard(guard) as Run }), valid)).status).toBe(500);
    expect(log.mock.calls[0]![0]).toContain("Throw an error");
  });

  test("true is enough for a guard without a user", async () => {
    expect((await call(build({ before: async () => true }), valid)).status).toBe(200);
    expect((await call(build({ before: defineGuard(async () => true) }), valid)).status).toBe(200);
  });

  test("errors follow the rules of the handler", async () => {
    const ErrLocked = defineError("LOCKED", 423);
    const before = defineGuard(async () => {
      throw ErrLocked.new("Locked");
    });
    expect((await call(build({ before, errors: [ErrLocked] }), valid)).status).toBe(423);
    expect(log).not.toHaveBeenCalled();
    expect((await call(build({ before }), valid)).status).toBe(500);
    expect(log).toHaveBeenCalledOnce();
  });

  test("a function that throws before it returns a promise rejects", async () => {
    const before = (() => {
      throw ErrForbidden.new("No");
    }) as unknown as GuardFunction;
    expect((await call(build({ before }), valid)).status).toBe(403);
    expect((await call(build({ before: defineGuard(before) }), valid)).status).toBe(403);
  });

  test("errors of Next.js are handled as in the handler", async () => {
    vi.stubEnv("__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS", "1");
    expect((await call(build({ before: defineGuard(async () => unauthorized()) }), valid)).status).toBe(401);
    const go = call(build({ before: defineGuard(async () => redirect("/login")) }), valid);
    await expect(go).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT") });
    const { DynamicServerError } = await import("next/dist/client/components/hooks-server-context.js");
    const stop = new DynamicServerError("cookies");
    const prerender = call(build({ before: defineGuard(async () => Promise.reject(stop)) }), valid);
    await expect(prerender).rejects.toBe(stop);
    expect(log).not.toHaveBeenCalled();
  });

  test("cookies and headers of the guard are sent only if the handler succeeds", async () => {
    const extend = defineGuard(async (_request, res) => {
      res.setCookie("session", "new");
      res.headers.set("x-guard", "1");
      return true;
    });
    const inline: GuardFunction = async (_request, res) => {
      res.setCookie("session", "new");
      res.headers.set("x-guard", "1");
      return true;
    };
    for (const options of [{ before: extend }, { before: inline }, { run: extend as Run }]) {
      const response = await call(build(options), valid);
      expect(response.headers.getSetCookie()).toEqual(["session=new; Path=/"]);
      expect(response.headers.get("x-guard")).toBe("1");
    }
    const fail = () => Promise.reject(ErrForbidden.new("No"));
    const failed = await call(build({ before: extend, run: fail }), valid);
    expect(failed.status).toBe(403);
    expect(failed.headers.getSetCookie()).toEqual([]);
    expect(failed.headers.get("x-guard")).toBeNull();
  });

  test("a guard can call another guard", async () => {
    const { lookup, requireUser } = sessionGuard();
    const requireAdmin = defineGuard(async (request) => {
      const user = await requireUser(request);
      if (user.name !== "ada") throw ErrForbidden.new("Admins only");
      return { ...user, admin: true };
    });
    const handler = build({ before: requireAdmin, run: requireUser });
    expect((await call(handler, withCookie)).status).toBe(200);
    expect(lookup).toHaveBeenCalledOnce();
    expect((await call(handler, valid)).status).toBe(401);
    const bob = { ...valid, headers: { ...valid.headers, cookie: "session=bob" } };
    expect((await call(handler, bob)).status).toBe(403);
  });

  test("a forgotten await is visible as an unhandled rejection", async () => {
    const { requireUser } = sessionGuard();
    const response = await call(build({ run: (request) => void requireUser(request) }), valid);
    expect(response.status).toBe(200);
    await response.text();
    await sleep(1);
    expect(unhandled.splice(0)).toEqual([expect.objectContaining({ code: "UNAUTHORIZED" })]);
  });

  test.each([undefined, null, {}])("before: %j fails when the module is loaded", (before) => {
    expect(() => build({ before: before as unknown as GuardFunction })).toThrow(/"before" must be a function/);
  });

  test("each call of a route checks again, even with the same request object", async () => {
    const { lookup, requireUser } = sessionGuard();
    const handler = defineHandler({ before: requireUser, handler: async function read() {} });
    const request = new NextRequest("http://app.test/api/x", { headers: { cookie: "session=ada" } });
    expect((await handler(request, { params: Promise.resolve({}) })).status).toBe(204);
    request.cookies.delete("session");
    expect((await handler(request, { params: Promise.resolve({}) })).status).toBe(401);
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});

test("a form is not read if the guard rejects", async () => {
  const handler = defineHandler({ before: sessionGuard().requireUser, form, handler: async function upload() {} });
  expect((await call(handler, { method: "POST", headers: { "content-type": "multipart/form-data" }, body: "x" })).status).toBe(401);
});

test("a guard only accepts the request of a handler", async () => {
  const { lookup, requireUser } = sessionGuard();
  const request = new NextRequest("http://app.test/api/x", { headers: { cookie: "session=ada" } });
  await expect(requireUser(request)).rejects.toThrow(/defineHandler, defineStream, or defineFile/);
  expect(lookup).not.toHaveBeenCalled();
});

test("a guard that reads request data stops the prerender", async () => {
  const { DynamicServerError } = await import("next/dist/client/components/hooks-server-context.js");
  const stop = new DynamicServerError("cookies");
  const request = new NextRequest("http://app.test/api/x");
  Object.defineProperty(request, "cookies", {
    get: () => {
      throw stop;
    },
  });
  const handler = defineHandler({ before: sessionGuard().requireUser, handler: async function read() {} });
  await expect(handler(request, { params: Promise.resolve({}) })).rejects.toBe(stop);
});
