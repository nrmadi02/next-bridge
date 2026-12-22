import { expect, type Page, test } from "@playwright/test";
import { type Runtime, runtimes } from "../../lib/calls";
import type { TicksRead } from "../../lib/ticks";
import { expectStopped, ticksLog, uniqueId } from "../ticks";
import { startCuttingProxy } from "./cutting-proxy";

// Streams that end by themselves are part of `runCalls`, see calls.spec.ts.

/** `limit`: the server says nothing more after this number of chunks. */
const kinds = [
  { kind: "sending", limit: undefined },
  { kind: "silent", limit: 2 },
];

async function openLab(page: Page, base = ""): Promise<void> {
  await page.goto(`${base}/lab`);
  await page.waitForFunction(() => window.demo);
}

/** Reads a stream in the page until something ends it. Resolves when `count` chunks have arrived. */
async function watch(page: Page, options: { runtime: Runtime; id: string; limit?: number; count: number }): Promise<void> {
  await page.evaluate(async ({ runtime, count, ...input }) => {
    const ticks = window.demo!.api[runtime].lab.ticks.watch.stream({ every: 20, ...input });
    await new Promise<void>((resolve, reject) => {
      (async () => {
        for await (const { index } of ticks) if (index === count - 1) resolve();
      })().catch(reject);
    });
  }, options);
}

for (const runtime of runtimes) {
  test.describe(runtime, () => {
    for (const { kind, limit } of kinds) {
      test(`break stops the handler of a ${kind} stream`, async ({ page }, { project }) => {
        const id = uniqueId(`break-${kind}`);
        await openLab(page);
        const leftAt = await page.evaluate(async ({ runtime, id, limit }) => {
          for await (const { index } of window.demo!.api[runtime].lab.ticks.watch.stream({ id, every: 20, limit })) {
            if (index === 1) break;
          }
          return Date.now();
        }, { runtime, id, limit });
        await expectStopped(project.name, runtime, id, leftAt);
      });

      test(`abort stops the handler of a ${kind} stream`, async ({ page }, { project }) => {
        const id = uniqueId(`abort-${kind}`);
        await openLab(page);
        const result = await page.evaluate(async ({ runtime, id, limit }) => {
          const controller = new AbortController();
          const { stream } = window.demo!.api[runtime].lab.ticks.watch;
          let leftAt = 0;
          try {
            for await (const { index } of stream({ id, every: 20, limit }, { signal: controller.signal })) {
              if (index !== 1) continue;
              // Later, so the client is waiting for the next chunk.
              setTimeout(() => {
                leftAt = Date.now();
                controller.abort();
              }, 50);
            }
            return { leftAt, error: "none" };
          } catch (error) {
            return { leftAt, error: (error as Error).name };
          }
        }, { runtime, id, limit });
        expect(result.error).toBe("AbortError");
        await expectStopped(project.name, runtime, id, result.leftAt);
      });

      for (const { way, leave } of [
        { way: "opening another page", leave: (page: Page) => page.goto("/") },
        { way: "closing the page", leave: (page: Page) => page.close() },
      ]) {
        test(`${way} stops the handler of a ${kind} stream`, async ({ page }, { project }) => {
          const id = uniqueId(`${way}-${kind}`);
          await openLab(page);
          await watch(page, { runtime, id, limit, count: 2 });
          const leftAt = Date.now();
          await leave(page);
          await expectStopped(project.name, runtime, id, leftAt);
        });
      }

      test(`break in a Server Component stops the handler of a ${kind} stream`, async ({ page, context, baseURL }, { project }) => {
        const id = uniqueId(`rsc-${kind}`);
        await context.addCookies([{ name: "probe", value: "abc123", url: baseURL! }]);
        await page.goto(`/rsc/ticks?${new URLSearchParams({ runtime, id, ...(limit && { limit: String(limit) }) })}`);
        const read: TicksRead = JSON.parse((await page.getByTestId("ticks").textContent()) as string);
        expect(read).toMatchObject({ indexes: [0, 1], probes: ["abc123", "abc123"] });
        await expectStopped(project.name, runtime, id, read.leftAt);
      });

      test(`break in a Server Action stops the handler of a ${kind} stream`, async ({ page, context, baseURL }, { project }) => {
        const id = uniqueId(`action-${kind}`);
        await context.addCookies([{ name: "probe", value: "abc123", url: baseURL! }]);
        await openLab(page);
        const read = await page.evaluate(
          ({ runtime, id, limit }) => window.demo!.readTicksInAction(runtime, { id, limit }),
          { runtime, id, limit },
        );
        expect(read).toMatchObject({ indexes: [0, 1], probes: ["abc123", "abc123"] });
        await expectStopped(project.name, runtime, id, read.leftAt);
      });
    }

    test("abort stops a handler that has not sent anything yet", async ({ page }, { project }) => {
      const id = uniqueId("abort-before-the-first-chunk");
      await openLab(page);
      const result = page.evaluate(async ({ runtime, id }) => {
        const controller = new AbortController();
        window.addEventListener("abort-now", () => controller.abort());
        try {
          for await (const _ of window.demo!.api[runtime].lab.ticks.watch.stream({ id, limit: 0 }, { signal: controller.signal }));
          return "no error";
        } catch (error) {
          return (error as Error).name;
        }
      }, { runtime, id });
      await ticksLog(project.name, runtime, id, "started");
      const leftAt = Date.now();
      await page.evaluate(() => window.dispatchEvent(new Event("abort-now")));
      expect(await result).toBe("AbortError");
      await expectStopped(project.name, runtime, id, leftAt);
    });

    for (const { cut, clean } of [
      { cut: "ends", clean: true },
      { cut: "breaks", clean: false },
    ]) {
      test(`a connection that ${cut} too early is STREAM_TRUNCATED`, async ({ page, baseURL }) => {
        const proxy = await startCuttingProxy(baseURL!, 2, clean);
        try {
          await openLab(page, proxy.url);
          const result = await page.evaluate(async (runtime) => {
            const { send } = window.demo!.api[runtime].chat;
            const received: string[] = [];
            try {
              for await (const { text } of send.stream({ body: { prompt: "one two three four" } })) received.push(text);
              return { received };
            } catch (error) {
              if (!send.isError(error, "STREAM_TRUNCATED")) throw error;
              return { received, code: error.code, status: error.status };
            }
          }, runtime);
          expect(result).toEqual({ received: ["one", "two"], code: "STREAM_TRUNCATED", status: 200 });
        } finally {
          await page.close();
          proxy.close();
        }
      });
    }

    test("a component shows the chunks, a typed error, and stops", async ({ page }) => {
      await page.goto("/chat");
      const chat = page.getByTestId(runtime);
      const send = async (prompt: string) => {
        await chat.getByLabel("Prompt").fill(prompt);
        await chat.getByRole("button", { name: "Send" }).click();
      };
      await send("Hello from here");
      await expect(chat.getByTestId("status")).toHaveText("done");
      await expect(chat.getByTestId("answer")).toHaveText("Hello from here");

      await send("one two secret");
      await expect(chat.getByTestId("status")).toHaveText("filtered: secret");
      await expect(chat.getByTestId("answer")).toHaveText("one two");

      await send("word ".repeat(200)); // 4 seconds
      await expect(chat.getByTestId("answer")).toContainText("word word");
      await chat.getByRole("button", { name: "Stop" }).click();
      await expect(chat.getByTestId("status")).toHaveText("stopped");
    });
  });
}
