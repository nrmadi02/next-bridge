import { CancelledError, dehydrate, hydrate, MutationObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import { unstable_serialize } from "swr";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../../src/client";
import { createServerClient } from "../../src/client/server";
import { json, manifestOf, rejection, TestServer } from "./helpers";

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: "session=abc" }),
  cookies: async () => ({ set: () => {}, getAll: () => [{ name: "session", value: "abc" }] }),
}));

const server = new TestServer();
beforeAll(() => server.start());
afterAll(() => server.stop());

let queries: QueryClient;
beforeEach(() => {
  server.reset();
  vi.stubGlobal("location", new URL(`${server.url}/some/page`));
  queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
});
afterEach(() => {
  queries.clear();
  vi.unstubAllGlobals();
});

const id = { name: "id", catchAll: false } as const;
const manifest = manifestOf({
  "post.getById": { segments: ["api", "post", id], input: "query" },
  "post.list": { segments: ["api", "post"], input: "query" },
  "post.touch": { segments: ["api", "post", id], method: "POST", body: true },
  "post.clear": { segments: ["api", "post"], method: "DELETE" },
  "files.read": { segments: ["api", "files", { name: "path", catchAll: "required" }] },
  "media.download": { kind: "file" },
  "media.export": { kind: "file", method: "POST" },
  "media.watch": { kind: "stream" },
});
const api: any = createClient(manifest);
const { getById, list, touch, clear } = api.post;

const noContent = () => {
  server.handle = (response) => response.writeHead(204).end();
};

describe("members", () => {
  it("exist only on the operations that support them", () => {
    const names = ["queryKey", "queryOptions", "swr", "mutationOptions"];
    const of = (op: object) => names.filter((name) => name in op);
    expect(of(getById)).toEqual(["queryKey", "queryOptions", "swr"]);
    expect(of(touch)).toEqual(["mutationOptions"]);
    for (const op of Object.values<object>(api.media)) expect(of(op)).toEqual([]);
  });
});

describe("queryKey", () => {
  it("is the ID and the input", () => {
    expect(getById.queryKey({ id: "1", draft: true })).toEqual(["post.getById", { id: "1", draft: true }]);
    expect(getById.queryKey("1")).toEqual(["post.getById", { id: "1" }]);
    expect(getById.queryOptions("1").queryKey).toEqual(getById.queryKey("1"));
    expect(getById.swr("1")[0]).toEqual(getById.queryKey("1"));
  });

  it("is only the ID without input", () => {
    for (const input of [undefined, {}, { page: undefined }]) {
      expect(list.queryKey(input)).toStrictEqual(["post.list"]);
    }
    expect(list.queryKey({ page: 1, q: undefined })).toStrictEqual(["post.list", { page: 1 }]);
  });

  it("contains only JSON values", () => {
    const since = new Date(0);
    expect(list.queryKey({ since, ids: [1n, 2n] })).toStrictEqual([
      "post.list",
      { since: "1970-01-01T00:00:00.000Z", ids: ["1", "2"] },
    ]);
    expect(getById.queryKey(1n)).toEqual(["post.getById", { id: "1" }]);
  });

  it("does not check the input, but the request does", async () => {
    expect(getById.queryKey("")).toEqual(["post.getById", { id: "" }]);
    for (const [op, input] of [[getById, ""], [getById, null], [api.files.read, "a"], [list, "a"], [list, () => {}]]) {
      expect(await rejection(queries.fetchQuery(op.queryOptions(input)))).toBeInstanceOf(TypeError);
      expect(await rejection(op.swr(input)[1]())).toBeInstanceOf(TypeError);
    }
    expect(server.requests).toHaveLength(0);
  });

  it("works outside a browser, where the first render happens", () => {
    vi.unstubAllGlobals();
    expect(getById.queryOptions("1").queryKey).toEqual(["post.getById", { id: "1" }]);
  });
});

describe("React Query", () => {
  it("sends the input and the options", async () => {
    server.handle = (response) => json(response, 200, { title: "Hi" });
    const options = getById.queryOptions({ id: "1", draft: true }, { headers: { "x-a": "1" } });
    expect(Object.keys(options)).toEqual(["queryKey", "queryFn"]);
    expect(options.queryKey).toEqual(getById.queryKey({ draft: true, id: "1" }));
    expect(await queries.fetchQuery(options)).toEqual({ title: "Hi" });
    expect(server.last.url).toBe("/api/post/1?draft=true");
    expect(server.last.headers["x-a"]).toBe("1");
  });

  it("shares the cache between both forms of the input", async () => {
    await queries.fetchQuery(getById.queryOptions("1"));
    await queries.fetchQuery(getById.queryOptions({ id: "1" }));
    await queries.fetchQuery(list.queryOptions({ b: 1, a: new Date(0) }));
    await queries.fetchQuery(list.queryOptions({ a: new Date(0), b: 1 }));
    expect(server.requests).toHaveLength(2);
  });

  it("gives null for a response without content", async () => {
    noContent();
    expect(await queries.fetchQuery(getById.queryOptions("1"))).toBeNull();
  });

  it("invalidates every input of the operation with queryKey()", async () => {
    const inputs = [{}, { page: 1 }, { page: 2 }];
    for (const input of inputs) await queries.fetchQuery(list.queryOptions(input));
    await queries.fetchQuery(getById.queryOptions("1"));
    const invalid = () => queries.getQueryCache().findAll({ predicate: (query) => query.state.isInvalidated });

    await queries.invalidateQueries({ queryKey: list.queryKey({ page: 1 }) });
    expect(invalid().map((query) => query.queryKey)).toEqual([list.queryKey({ page: 1 })]);
    await queries.invalidateQueries({ queryKey: list.queryKey() });
    expect(invalid().map((query) => query.queryKey)).toEqual(inputs.map(list.queryKey));
  });

  it("aborts the request when the query is cancelled", async () => {
    const closed = new Promise<void>((resolve) => {
      server.handle = (response) => void response.on("close", resolve);
    });
    const options = getById.queryOptions("1");
    const failure = rejection(queries.fetchQuery(options));
    await vi.waitFor(() => expect(server.requests).toHaveLength(1));
    await queries.cancelQueries({ queryKey: options.queryKey });
    expect(await failure).toBeInstanceOf(CancelledError);
    await closed;
  });

  it("uses data that was prefetched with the server client", async () => {
    server.handle = (response) => json(response, 200, { title: "Hi" });
    const remote: any = createServerClient(manifest, { baseUrl: server.url });
    const input = { id: 1n, since: new Date(0) };
    const prefetched = new QueryClient();
    await prefetched.prefetchQuery(remote.post.getById.queryOptions(input));
    expect(server.last.headers.cookie).toBe("session=abc");

    hydrate(queries, JSON.parse(JSON.stringify(dehydrate(prefetched))));
    prefetched.clear();
    const observer = new QueryObserver(queries, getById.queryOptions(input));
    const stop = observer.subscribe(() => {});
    expect(observer.getCurrentResult()).toMatchObject({ data: { title: "Hi" }, fetchStatus: "idle" });
    stop();
    expect(server.requests).toHaveLength(1);
  });

  it("runs mutations", async () => {
    const options = touch.mutationOptions({ headers: { "x-a": "1" } });
    expect(options).toEqual({ mutationKey: ["post.touch"], mutationFn: expect.any(Function) });
    server.handle = (response) => json(response, 200, { title: "Hi" });
    const mutation = new MutationObserver<any, Error, any>(queries, options);
    expect(await mutation.mutate({ id: "1", body: { note: "x" } })).toEqual({ title: "Hi" });
    expect(server.last).toMatchObject({ method: "POST", url: "/api/post/1", body: '{"note":"x"}' });
    expect(server.last.headers["x-a"]).toBe("1");
    await mutation.mutate("2");
    expect(server.last).toMatchObject({ url: "/api/post/2", body: "" });
  });

  it("runs a mutation without input or content", async () => {
    noContent();
    const mutation = new MutationObserver<any, Error, any>(queries, clear.mutationOptions());
    expect(await mutation.mutate(undefined)).toBeUndefined();
    expect(server.last).toMatchObject({ method: "DELETE", url: "/api/post" });
  });
});

describe("SWR", () => {
  it("sends the input and the options, not the key", async () => {
    server.handle = (response) => json(response, 200, { title: "Hi" });
    const [key, fetcher] = getById.swr("1", { headers: { "x-a": "1" } });
    expect(await fetcher(key)).toEqual({ title: "Hi" });
    expect(server.last.url).toBe("/api/post/1");
    expect(server.last.headers["x-a"]).toBe("1");
  });

  it("gives undefined for a response without content", async () => {
    noContent();
    expect(await getById.swr("1")[1]()).toBeUndefined();
  });

  it("has a key with the same hash after hydration", () => {
    const [key] = list.swr({ since: new Date(0), id: 1n, page: 1 });
    expect(unstable_serialize(JSON.parse(JSON.stringify(key)))).toBe(unstable_serialize(key));
    expect(unstable_serialize(list.queryKey({ page: 1, id: 1n, since: new Date(0) }))).toBe(unstable_serialize(key));
  });
});
