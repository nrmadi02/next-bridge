import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createClient } from "../../src/client";
import { json, manifestOf, rejection, TestServer } from "./helpers";

// The option `fetch` of createClient.

const server = new TestServer();
beforeAll(() => server.start());
afterAll(() => server.stop());
beforeEach(() => {
  server.reset();
  vi.stubGlobal("location", new URL(`${server.url}/page`));
});
afterEach(() => vi.unstubAllGlobals());

const manifest = manifestOf({
  "a.get": {},
  "a.create": { method: "POST", body: true },
  "a.upload": { method: "POST", input: "form" },
  "a.file": { kind: "file" },
  "a.watch": { kind: "stream" },
});
type Fetch = (request: Request) => Promise<Response>;
const clientWith = (fetch: Fetch, options = {}): any => createClient(manifest, { fetch, ...options });

const events = (text: string) => (response: any) => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.write(text);
};

it("gets a complete request, and can add headers", async () => {
  const seen: Request[] = [];
  const api = clientWith((request) => {
    seen.push(request);
    request.headers.set("x-csrf", "token");
    return fetch(request);
  });
  server.handle = (response) => json(response, 201, { id: 1 });
  expect(await api.a.create({ body: { n: 1 } }, { headers: { "x-call": "1" } })).toEqual({ id: 1 });
  expect(server.last).toMatchObject({ method: "POST", url: "/api", body: '{"n":1}' });
  expect(server.last.headers).toMatchObject({ "content-type": "application/json", "x-call": "1", "x-csrf": "token" });
  expect(seen).toHaveLength(1);
  expect(seen[0]).toBeInstanceOf(Request);
  expect(seen[0]!.url).toBe(`${server.url}/api`);
});

it("sees the response of a call that fails", async () => {
  const statuses: number[] = [];
  const api = clientWith(async (request) => {
    const response = await fetch(request);
    statuses.push(response.status);
    return response;
  });
  server.handle = (response) => json(response, 401, { code: "UNAUTHORIZED", message: "Log in" });
  expect(await api.a.get.safe()).toMatchObject({ ok: false, error: { code: "UNAUTHORIZED", status: 401, operation: "a.get" } });
  expect(statuses).toEqual([401]);
});

it("is used for uploads, files, and streams", async () => {
  const methods: string[] = [];
  const api = clientWith((request) => {
    methods.push(request.method);
    request.headers.set("x-csrf", "token");
    return fetch(request);
  });
  await api.a.upload({ title: "é", file: new File(["abc"], "a.txt") });
  const form = await server.last.form();
  expect(form.get("title")).toBe("é");
  expect(await (form.get("file") as File).text()).toBe("abc");
  expect(server.last.headers["x-csrf"]).toBe("token");

  server.handle = (response) => response.writeHead(200, { "content-disposition": "attachment" }).end("abc");
  expect(await (await api.a.file()).blob.text()).toBe("abc");
  expect(server.last.headers["x-csrf"]).toBe("token");

  server.handle = (response) => {
    events("event: data\ndata: 1\n\nevent: data\ndata: 2\n\nevent: done\ndata: {}\n\n")(response);
    response.end();
  };
  const chunks: unknown[] = [];
  for await (const chunk of api.a.watch.stream()) chunks.push(chunk);
  expect(chunks).toEqual([1, 2]);
  expect(server.last.headers["x-csrf"]).toBe("token");
  expect(methods).toEqual(["POST", "GET", "GET"]);
});

it("is called as a plain function", async () => {
  // Like the `fetch` of a browser, which rejects any other `this`.
  const thisValues: unknown[] = [];
  const api = clientWith(function (this: unknown, request) {
    thisValues.push(this);
    return fetch(request);
  });
  await api.a.get();
  expect(thisValues).toEqual([undefined]);
});

it("is not called for input that the browser rejects", async () => {
  const custom = vi.fn<Fetch>((request) => fetch(request));
  const schema = { "~standard": { version: 1, vendor: "test", validate: () => ({ issues: [{ message: "no" }] }) } };
  const api = clientWith(custom, {
    validators: { version: 1, types: [], operations: { "a.create": { runtime: "ts", body: schema } } },
  });
  const error = await rejection(api.a.create({ body: {} }));
  expect(error).toMatchObject({ code: "VALIDATION_ERROR", status: undefined, operation: "a.create" });
  expect((await api.a.create.validate({ body: {} })).error.operation).toBe("a.create");
  expect(custom).not.toHaveBeenCalled();
  await api.a.get();
  expect(custom).toHaveBeenCalledTimes(1);
});

it.each([
  ["rejects", async () => Promise.reject(new Error("offline"))],
  [
    "throws",
    () => {
      throw new Error("offline");
    },
  ],
])("reports a function that %s as NETWORK_ERROR", async (_name, custom) => {
  const error = await rejection(clientWith(custom as Fetch).a.get());
  expect(error).toMatchObject({ code: "NETWORK_ERROR", status: undefined, operation: "a.get" });
  expect(error.cause.message).toBe("offline");
});

it("passes the signal on", async () => {
  const controller = new AbortController();
  const closed = new Promise<void>((resolve) => {
    server.handle = (response) => {
      response.on("close", resolve);
      controller.abort();
    };
  });
  const error = await rejection(clientWith((request) => fetch(request)).a.get.safe(undefined, { signal: controller.signal }));
  expect(error).toBe(controller.signal.reason);
  await closed;
});

it("ends an aborted call although the function ignores the signal", async () => {
  const controller = new AbortController();
  const custom = vi.fn<Fetch>(() => {
    setTimeout(() => controller.abort(), 10);
    return new Promise(() => {});
  });
  const api = clientWith(custom);
  expect(await rejection(api.a.get(undefined, { signal: controller.signal }))).toBe(controller.signal.reason);
  // And it is not called at all if the signal is already aborted, just as nothing is sent without it.
  expect(await rejection(api.a.get(undefined, { signal: controller.signal }))).toBe(controller.signal.reason);
  expect(custom).toHaveBeenCalledTimes(1);
});

it("ends an aborted call while the body arrives although the function ignores the signal", async () => {
  server.handle = (response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.write("[1");
  };
  const ignoring = clientWith((request) => fetch(request.url));
  for (const operation of [ignoring.a.get, ignoring.a.file]) {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    expect(await rejection(operation(undefined, { signal: controller.signal }))).toBe(controller.signal.reason);
  }
});

it("closes a response that comes after the call was aborted", async () => {
  const closed = new Promise<void>((resolve) => {
    server.handle = (response) => {
      response.on("close", resolve);
      events("event: data\ndata: 1\n\n")(response);
    };
  });
  const controller = new AbortController();
  const api = clientWith(async (request) => {
    const response = await fetch(request.url);
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 20));
    return response;
  });
  const read = async () => {
    for await (const _ of api.a.watch.stream(undefined, { signal: controller.signal }));
  };
  expect(await rejection(read())).toBe(controller.signal.reason);
  await closed;
});

it.each(["break", "abort"])("closes the connection of a stream after %s", async (way) => {
  const closed = new Promise<void>((resolve) => {
    server.handle = (response) => {
      response.on("close", resolve);
      events("event: data\ndata: 1\n\n")(response);
    };
  });
  const controller = new AbortController();
  const read = async () => {
    for await (const _ of clientWith((request) => fetch(request)).a.watch.stream(undefined, { signal: controller.signal })) {
      if (way === "break") break;
      controller.abort();
    }
  };
  if (way === "break") await read();
  else expect(await rejection(read())).toBe(controller.signal.reason);
  await closed;
});

it("does not need the global fetch, which is otherwise looked up for each call", async () => {
  const api = clientWith(async () => Response.json("custom"));
  const plain: any = createClient(manifest);
  vi.stubGlobal("fetch", async () => Response.json("global"));
  expect(await api.a.get()).toBe("custom");
  expect(await plain.a.get()).toBe("global");
});
