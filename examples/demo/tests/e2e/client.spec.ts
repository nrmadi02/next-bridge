import { expect, type Page, type Request, test } from "@playwright/test";
import { runtimes } from "../../lib/calls";
import { expectStopped, uniqueId } from "../ticks";

// `isError(error)`, and the option `fetch` of createClient.

async function openLab(page: Page): Promise<void> {
  await page.goto("/lab");
  await page.waitForFunction(() => window.demo);
}

for (const runtime of runtimes) {
  test.describe(runtime, () => {
    test("isError without a code accepts only the errors of the same operation", async ({ page }) => {
      await openLab(page);
      const result = await page.evaluate(async (runtime) => {
        const { api } = window.demo!;
        const { lab, posts, chat } = api[runtime];
        const { fail } = lab.errors;
        const other = api[runtime === "go" ? "ts" : "go"].lab.errors.fail;

        const error: unknown = await fail("domain-with-data").catch((error) => error);
        let available: number | undefined;
        if (fail.isError(error)) {
          switch (error.code) {
            case "OUT_OF_STOCK":
              available = error.data.available;
              break;
            default:
              throw error;
          }
        }

        let word: string | undefined;
        const isStreamError: boolean[] = [];
        try {
          for await (const _ of chat.send.stream({ body: { prompt: "this is secret stuff" } }));
        } catch (error) {
          isStreamError.push(chat.send.isError(error), fail.isError(error));
          if (chat.send.isError(error) && error.code === "CONTENT_FILTERED") word = error.data.word;
        }
        // Rejected in the browser.
        const invalid = await posts.create.safe({ body: { title: "x", status: "draft", tags: [] } });
        const invalidOf = !invalid.ok && [posts.create.isError(invalid.error), posts.update.isError(invalid.error)];

        return {
          operation: fail.isError(error) && error.operation,
          available,
          others: [posts.getById.isError(error), other.isError(error), chat.send.isError(error)],
          otherWithCode: other.isError(error, "OUT_OF_STOCK"),
          isStreamError,
          word,
          invalidOf,
        };
      }, runtime);
      expect(result).toEqual({
        operation: `${runtime}.lab.errors.fail`,
        available: 2,
        others: [false, false, false],
        otherWithCode: true,
        isStreamError: [true, false],
        word: "secret",
        invalidOf: [true, false],
      });
    });

    test("the fetch option sends every kind of request", async ({ page }) => {
      const sent: Request[] = [];
      page.on("request", (request) => {
        if (request.url().includes(`/api/${runtime}/`)) sent.push(request);
      });
      await openLab(page);
      const result = await page.evaluate(async (runtime) => {
        const seen: string[] = [];
        const api = window.demo!.withFetch(async (request) => {
          request.headers.set("x-csrf-token", "abc");
          const response = await fetch(request);
          seen.push(`${request.method} ${response.status}`);
          return response;
        })[runtime];

        const user = await api.session.current.safe();
        const list = await api.posts.list({ limit: 1 }, { headers: { "x-call": "1" } });
        const file = new File(["abc"], "é.txt", { type: "text/plain" });
        const uploaded = await api.lab.upload.send({ title: "a", tags: [], file });
        const { blob } = await api.lab.download.open({ kind: "whole", size: 1000 });
        const words: string[] = [];
        for await (const { text } of api.chat.send.stream({ body: { prompt: "one two" } })) words.push(text);
        // Rejected in the browser, so it does not get there.
        const invalid = await api.posts.create.safe({ body: { title: "x", status: "draft", tags: [] } });
        return {
          user: user.ok || user.error.code,
          items: list.items.length,
          filename: uploaded.file.filename,
          size: blob.size,
          words,
          invalid: invalid.ok || invalid.error.status === undefined,
          seen,
        };
      }, runtime);
      expect(result).toEqual({
        user: "UNAUTHORIZED",
        items: 1,
        filename: "é.txt",
        size: 1000,
        words: ["one", "two"],
        invalid: true,
        seen: ["GET 401", "GET 200", "POST 200", "GET 200", "POST 200"],
      });
      expect(sent).toHaveLength(5);
      for (const request of sent) expect((await request.allHeaders())["x-csrf-token"]).toBe("abc");
      expect((await sent[1]!.allHeaders())["x-call"]).toBe("1");
    });

    test("the fetch option can be the fetch of the browser", async ({ page }) => {
      await openLab(page);
      // It rejects any `this` but the window.
      const items = await page.evaluate(
        async (runtime) => (await window.demo!.withFetch(fetch)[runtime].posts.list({ limit: 1 })).items.length,
        runtime,
      );
      expect(items).toBe(1);
    });

    for (const way of ["break", "abort"] as const) {
      test(`${way} stops the handler of a stream that the fetch option has requested`, async ({ page }, { project }) => {
        const id = uniqueId(`fetch-option-${way}`);
        await openLab(page);
        const result = await page.evaluate(async ({ runtime, id, way }) => {
          const { stream } = window.demo!.withFetch((request) => {
            request.headers.set("x-csrf-token", "abc");
            return fetch(request);
          })[runtime].lab.ticks.watch;
          const controller = new AbortController();
          let leftAt = 0;
          try {
            // The handler is silent after two chunks, so only the closed connection can stop it.
            for await (const { index } of stream({ id, every: 20, limit: 2 }, { signal: controller.signal })) {
              if (index !== 1) continue;
              leftAt = Date.now();
              if (way === "break") break;
              controller.abort();
            }
            return { leftAt, error: "none" };
          } catch (error) {
            return { leftAt, error: (error as Error).name };
          }
        }, { runtime, id, way });
        expect(result.error).toBe(way === "break" ? "none" : "AbortError");
        await expectStopped(project.name, runtime, id, result.leftAt);
      });
    }
  });
}
