import * as v from "valibot";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { defineFile, defineHandler, defineStream } from "../../src/server/index";
import { call } from "./call";

const MB = 1024 * 1024;
const TYPE = "multipart/form-data; boundary=B";

/** The parts of a form, with the bytes as they are on the wire. */
const part = (disposition: string, content: string, ...headers: string[]) =>
  `--B\r\n${[`Content-Disposition: form-data; ${disposition}`, ...headers].join("\r\n")}\r\n\r\n${content}\r\n`;
const raw = (body: BodyInit | null, type = TYPE) => ({ method: "POST", headers: { "content-type": type }, body });
const formOf = (entries: [string, string | File][]) => {
  const form = new FormData();
  for (const [name, value] of entries) form.append(name, value);
  return { method: "POST", body: form };
};

async function errorOf(response: Response) {
  const { code, message } = await response.json();
  return { status: response.status, code, message };
}
async function pathsOf(response: Response) {
  const body = await response.json();
  expect(body.code).toBe("VALIDATION_ERROR");
  return body.data.issues.map((issue: { path: string }) => issue.path);
}

/** Returns every entry as it arrives. */
const echo = defineHandler({
  form: z.looseObject({}),
  handler: async function upload({ form }) {
    const entries = Object.entries(form).map(async ([name, value]) =>
      value instanceof File
        ? [name, { name: value.name, type: value.type, text: await value.text() }]
        : [name, value],
    );
    return Object.fromEntries(await Promise.all(entries));
  },
});

const zodHandler = defineHandler({
  params: z.object({ id: z.string().min(2) }),
  form: z.object({
    title: z.string().min(2),
    file: z.instanceof(File),
    cover: z.instanceof(File).optional(),
    more: z.array(z.instanceof(File)),
    tags: z.array(z.string()).optional(),
  }),
  arrays: ["more", "tags"],
  handler: async function upload({ params, form }) {
    return { ...params, ...form, file: form.file.name, cover: form.cover?.name, more: form.more.map((file) => file.name) };
  },
});
const valibotHandler = defineHandler({
  params: v.object({ id: v.pipe(v.string(), v.minLength(2)) }),
  form: v.object({
    title: v.pipe(v.string(), v.minLength(2)),
    file: v.file(),
    cover: v.optional(v.file()),
    more: v.array(v.file()),
    tags: v.optional(v.array(v.string())),
  }),
  arrays: ["more", "tags"],
  handler: async function upload({ params, form }) {
    return { ...params, ...form, file: form.file.name, cover: form.cover?.name, more: form.more.map((file) => file.name) };
  },
});

describe.each([
  ["Zod", zodHandler],
  ["Valibot", valibotHandler],
])("%s", (_name, handler) => {
  const file = (name: string) => new File([name], name);
  const params = { id: "u1" };

  test("passes text, one file, and many files", async () => {
    const init = formOf([
      ["title", "Halo"],
      ["title", "second"],
      ["file", file("a")],
      ["more", file("b")],
      ["more", file("c")],
      ["tags", "x"],
      ["other", "ignored"],
    ]);
    expect(await (await call(handler, { ...init, params })).json()).toEqual({
      ...{ id: "u1", title: "Halo", file: "a", more: ["b", "c"], tags: ["x"] },
    });
  });

  test("a missing array is [] if the schema requires it, and stays missing otherwise", async () => {
    const response = await call(handler, { ...formOf([["title", "Halo"], ["file", file("a")]]), params });
    expect(await response.json()).toEqual({ id: "u1", title: "Halo", file: "a", more: [] });
  });

  test("reports params and form at once, also a text where a file belongs and the reverse", async () => {
    const init = formOf([["title", file("a")], ["file", "text"], ["more", file("a")], ["more", "text"]]);
    const response = await call(handler, { ...init, params: { id: "u" } });
    expect((await pathsOf(response)).sort()).toEqual(["file", "id", "more.1", "title"]);
  });

  test("no body is an empty form, whatever the content type", async () => {
    for (const init of [{ method: "POST" }, raw(""), raw("", "text/plain"), raw("--B--\r\n"), raw("--B--")]) {
      expect((await pathsOf(await call(handler, { ...init, params }))).sort()).toEqual(["file", "title"]);
    }
  });

  test("an empty file input counts as missing", async () => {
    const empty = (name: string) => part(`name="${name}"; filename=""`, "", "Content-Type: application/octet-stream");
    const body = `${part('name="title"', "Halo")}${empty("file")}${empty("cover")}${empty("more")}--B--\r\n`;
    expect(await pathsOf(await call(handler, { ...raw(body), params }))).toEqual(["file"]);
    const complete = `${part('name="file"; filename="a"', "")}${body}`;
    expect(await (await call(handler, { ...raw(complete), params })).json()).toEqual({
      ...{ id: "u1", title: "Halo", file: "a", more: [] },
    });
  });
});

describe("names", () => {
  const names = async (disposition: string) => (await (await call(echo, raw(`${part(disposition, "x")}--B--\r\n`))).json());

  test.each([
    ["é日😀.txt", "é日😀.txt"],
    ["../../etc/passwd", "passwd"],
    ["/abs/a.txt", "a.txt"],
    ["C:\\dir\\a.txt", "C:\\dir\\a.txt"],
    ["a%22%0D%0A.txt", 'a"\r\n.txt'],
    ["100%25%2F.txt", "100%25%2F.txt"],
    ["a;b=c.txt", "a;b=c.txt"],
    ["__proto__", "__proto__"],
  ])("file name %j arrives as %j", async (sent, received) => {
    expect(await names(`name="f"; filename="${sent}"`)).toEqual({ f: { name: received, type: "text/plain", text: "x" } });
  });

  test("a file without a name is kept if it has content", async () => {
    expect(await names('name="f"; filename=""')).toEqual({ f: { name: "", type: "text/plain", text: "x" } });
  });

  test("the type and content survive when the folder is removed from the name", async () => {
    const response = await call(echo, raw(`${part('name="f"; filename="d/a.png"', "\r\n--x", "Content-Type: image/png")}--B--\r\n`));
    expect(await response.json()).toEqual({ f: { name: "a.png", type: "image/png", text: "\r\n--x" } });
  });

  test("field names are decoded the same way", async () => {
    expect(await names('name="a%22b%0D%0Aé%41"')).toEqual({ 'a"b\r\né%41': "x" });
  });
});

describe("syntax", () => {
  const full = `${part('name="t"', "hello")}${part('name="f"; filename="a.txt"', "file\r\ncontent", "Content-Type: text/plain")}--B--\r\n`;
  const lastBoundary = full.lastIndexOf("--B--");

  test("a form that was cut off anywhere is BAD_REQUEST", async () => {
    // "--B--" without the line break after it is complete. Node 26 also accepts half of the line break.
    for (let length = 1; length < lastBoundary + "--B--".length; length++) {
      const response = await call(echo, raw(full.slice(0, length)));
      expect(response.status, JSON.stringify(full.slice(0, length))).toBe(400);
      expect((await response.json()).code).toBe("BAD_REQUEST");
    }
    for (const body of [full, full.slice(0, -2)]) expect((await call(echo, raw(body))).status).toBe(200);
  });

  test("the message names the Next.js option that cuts bodies", async () => {
    expect((await errorOf(await call(echo, raw(full.slice(0, 80))))).message).toContain("experimental.proxyClientMaxBodySize");
  });

  test.each([
    ["no boundary parameter", full, "multipart/form-data"],
    ["another boundary", full, "multipart/form-data; boundary=C"],
    ["JSON as the body", "{}", TYPE],
  ])("%s is BAD_REQUEST", async (_name, body, type) => {
    expect(await errorOf(await call(echo, raw(body, type)))).toMatchObject({ status: 400, code: "BAD_REQUEST" });
  });

  test.each([TYPE, 'Multipart/Form-Data; charset=utf-8; boundary="B"'])("content type %j is accepted", async (type) => {
    expect((await call(echo, raw(full, type))).status).toBe(200);
  });

  test.each(["application/x-www-form-urlencoded", "application/json", "multipart/mixed; boundary=B", "multipart/form-datax"])(
    "content type %j is UNSUPPORTED_MEDIA_TYPE",
    async (type) => {
      const error = await errorOf(await call(echo, raw(full, type)));
      expect(error).toMatchObject({ status: 415, code: "UNSUPPORTED_MEDIA_TYPE" });
      expect(error.message).toContain("multipart/form-data");
    },
  );
});

describe("size", () => {
  const overhead = `${part('name="f"; filename="a"', "")}--B--\r\n`.length;
  const sized = (size: number) => raw(`${part('name="f"; filename="a"', "a".repeat(size - overhead))}--B--\r\n`);
  const size = defineHandler({
    form: z.object({ f: z.instanceof(File) }),
    handler: async function size({ form }) {
      return form.f.size;
    },
  });

  test("10 MB in total is accepted and one byte more is not", async () => {
    expect(await (await call(size, sized(10 * MB))).json()).toBe(10 * MB - overhead);
    expect(await errorOf(await call(size, sized(10 * MB + 1)))).toMatchObject({ status: 413, code: "PAYLOAD_TOO_LARGE" });
  });

  test("the limit holds without Content-Length and with a false one, and reading stops there", async () => {
    for (const length of [undefined, "5"]) {
      let read = 0;
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          read++;
          controller.enqueue(new Uint8Array(MB));
        },
        cancel,
      });
      // The content type is wrong, but the size is checked first.
      const headers = new Headers({ "content-type": "text/plain" });
      if (length) headers.set("content-length", length);
      const init = { method: "POST", headers, body, duplex: "half" as const };
      expect(await errorOf(await call(size, init))).toMatchObject({ status: 413, code: "PAYLOAD_TOO_LARGE" });
      expect(read).toBeLessThan(15);
      expect(cancel).toHaveBeenCalled();
    }
  });

  test("maxBodySize changes the limit, and the origin is checked before it", async () => {
    const handler = defineHandler({ form: z.object({}), maxBodySize: 200, handler: async function upload() {} });
    expect((await call(handler, sized(200))).status).toBe(204);
    expect((await call(handler, sized(201))).status).toBe(413);
    const { headers, ...init } = sized(201);
    expect((await call(handler, { ...init, headers: { ...headers, "sec-fetch-site": "cross-site" } })).status).toBe(403);
  });
});

test("streams and files take a form too", async () => {
  const form = z.object({ t: z.string() });
  const stream = defineStream({
    form,
    handler: async function* chat({ form }) {
      yield form.t;
    },
  });
  const file = defineFile({
    form,
    handler: async function convert({ form }) {
      return { body: form.t };
    },
  });
  expect(await (await call(stream, formOf([["t", "a"]]))).text()).toBe('event: data\ndata: "a"\n\nevent: done\ndata: {}\n\n');
  expect(await (await call(file, formOf([["t", "a"]]))).text()).toBe("a");
});

test("form cannot be combined with query or body", () => {
  const form = z.object({});
  const handler = async function upload() {};
  // @ts-expect-error
  expect(() => defineHandler({ form, query: z.object({}), handler })).toThrow(TypeError);
  // @ts-expect-error
  expect(() => defineHandler({ form, body: z.object({}), handler })).toThrow(TypeError);
});

test("many different names do not block the server", async () => {
  const names = Array.from({ length: 50_000 }, (_, i) => `n${i}`);
  const body = `${names.map((name) => part(`name="${name}"`, "")).join("")}--B--\r\n`;
  const handler = defineHandler({
    form: z.object({ n0: z.string(), n1: z.array(z.string()) }),
    arrays: ["n1"],
    handler: async function upload({ form }) {
      return form;
    },
  });
  const started = performance.now();
  await new Response(body, { headers: { "content-type": TYPE } }).formData();
  const parsing = performance.now() - started;
  const response = await call(handler, raw(body));
  expect(await response.json()).toEqual({ n0: "", n1: [""] });
  expect(performance.now() - started - parsing).toBeLessThan(5 * parsing + 500);
});
