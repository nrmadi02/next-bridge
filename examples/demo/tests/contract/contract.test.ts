import { describe, expect, test } from "vitest";
import { type Case, type Expected, groups, type Mode } from "./cases";
import { checksum, parseEvents, type Request, type Response, send } from "./http";
import { servers } from "./servers";

describe.each(servers)("$mode", ({ mode, url }) => {
  describe.each(Object.entries(groups))("%s", (_group, cases) => {
    test.each(cases)("$name", async (item) => {
      const [go, ts] = await Promise.all([call(url, "go", item), call(url, "ts", item)]);

      expect.soft(go, "Go").toEqual(expectedFor(item, "go", mode));
      expect.soft(ts, "TypeScript").toEqual(expectedFor(item, "ts", mode));
    });
  });
});

async function call(url: string, runtime: "go" | "ts", item: Case): Promise<Expected> {
  const request: Request = { ...item.request, path: `/api/${runtime}${item.request.path}` };
  let response: Response | undefined;
  for (let attempt = 1; !response; attempt++) {
    try {
      response = await send(url, request);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!item.mayBreak || !["EPIPE", "ECONNRESET"].includes(code) || attempt === 10) throw error;
    }
  }
  const { status, headers, text, bytes, cookies } = response;
  // Only the headers that the case names. Next.js adds others, which differ between the modes.
  const names = Object.keys(resolve(item.expected, "prod").headers ?? {});
  return {
    status,
    body: headers["content-disposition"]
      ? checksum(bytes)
      : headers["content-type"] === "text/event-stream" ? parseEvents(text) : text === "" ? undefined : parse(text),
    headers: Object.fromEntries(names.map((name) => [name, headers[name]])),
    cookies,
  };
}

function expectedFor(item: Case, runtime: "go" | "ts", mode: Mode): Expected {
  const expected = (runtime === "ts" && item.differs?.ts) || resolve(item.expected, mode);
  return { body: undefined, headers: {}, cookies: [], ...expected };
}

const resolve = (expected: Case["expected"], mode: Mode) =>
  typeof expected === "function" ? expected(mode) : expected;

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return `not JSON: ${text.slice(0, 200)}`;
  }
}
