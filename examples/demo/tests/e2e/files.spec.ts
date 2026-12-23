import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { runtimes } from "../../lib/calls";
import { generate } from "../../lib/files";
import { expectStopped, ticksLog, uniqueId } from "../ticks";

// `runCalls` also sends and receives files, in the browser and on the server, see calls.spec.ts.

const checksum = (data: Uint8Array) => `${data.length} bytes, ${createHash("sha256").update(data).digest("hex")}`;
const NAME = "Größe ✓ \"1\".bin";

for (const runtime of runtimes) {
  test.describe(runtime, () => {
    test("a form uploads several files", async ({ page }) => {
      await page.goto("/files");
      const section = page.getByTestId(runtime);
      const files = [
        { name: 'Größe ✓ "1".txt', mimeType: "text/plain", buffer: Buffer.from("a\nb") },
        { name: "large.bin", mimeType: "application/octet-stream", buffer: Buffer.from(generate(3_000_000)) },
        { name: "empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) },
      ];
      await section.getByLabel("Files").setInputFiles(files);
      await section.getByRole("button", { name: "Upload" }).click();
      await expect(section.getByTestId("status")).toHaveText("sent");
      await expect(section.getByRole("listitem")).toHaveText(
        files.map(({ name, mimeType, buffer }) => `${name} (${mimeType}): ${checksum(buffer)}`),
      );
    });

    test("a form without a file is a validation error", async ({ page }) => {
      await page.goto("/files");
      const section = page.getByTestId(runtime);
      await section.getByRole("button", { name: "Upload" }).click();
      await expect(section.getByTestId("status")).toHaveText("VALIDATION_ERROR");
    });

    test("the server rejects a form without a file", async ({ page }) => {
      await page.goto("/lab");
      await page.waitForFunction(() => window.demo);
      const outcome = await page.evaluate(async (runtime) => {
        // What an <input type="file"> without a file gives.
        const file = new File([], "", { type: "application/octet-stream" });
        const result = await window.demo!.unchecked[runtime].lab.upload.send.safe({ title: "From a form", tags: [], file });
        if (result.ok || result.error.code !== "VALIDATION_ERROR") return "something else";
        return { status: result.error.status, paths: result.error.data.issues.map(({ path }) => path) };
      }, runtime);
      expect(outcome).toEqual({ status: 400, paths: ["file"] });
    });

    test("the client downloads a file, and reports one that fails", async ({ page }) => {
      await page.goto("/files");
      const section = page.getByTestId(runtime);
      await section.getByRole("button", { name: "Download", exact: true }).click();
      await expect(section.getByTestId("status")).toHaveText(`${NAME}: ${checksum(generate(1_000_000))}`);
      await section.getByRole("button", { name: "Download that fails" }).click();
      await expect(section.getByTestId("status")).toHaveText("NETWORK_ERROR");
    });

    test("a link downloads a file, and one that fails is not saved", async ({ page }) => {
      await page.goto("/files");
      const section = page.getByTestId(runtime);
      const click = async (name: string) => {
        const [download] = await Promise.all([page.waitForEvent("download"), section.getByRole("link", { name, exact: true }).click()]);
        return download;
      };
      const saved = await click("Link");
      expect(checksum(await readFile(await saved.path()))).toBe(checksum(generate(1_000_000)));
      // Chromium replaces the quotes, which file names on Windows cannot have.
      expect(saved.suggestedFilename()).toBe("Größe ✓ _1_.bin");
      expect(await (await click("Link that fails")).failure()).not.toBeNull();
    });

    test("every download that fails in the middle is NETWORK_ERROR", async ({ page }) => {
      await page.goto("/lab");
      await page.waitForFunction(() => window.demo);
      const outcomes = await page.evaluate(async (runtime) => {
        const { open } = window.demo!.api[runtime].lab.download;
        const inputs = ["application/octet-stream", "text/plain"].flatMap((type) =>
          [1000, 5_000_000].map((size) => ({ kind: "error", type, size })),
        );
        return Promise.all(
          inputs.map(async (input) => {
            const result = await open.safe(input);
            return result.ok ? `a file of ${result.data.blob.size} bytes` : result.error.code;
          }),
        );
      }, runtime);
      expect(outcomes).toEqual(Array(4).fill("NETWORK_ERROR"));
    });

    test("abort stops a download", async ({ page }, { project }) => {
      const id = uniqueId("abort-download");
      await page.goto("/lab");
      await page.waitForFunction(() => window.demo);
      const result = page.evaluate(async ({ runtime, id }) => {
        const controller = new AbortController();
        window.addEventListener("abort-now", () => controller.abort());
        const input = { kind: "endless", size: 100_000, id };
        return window.demo!.api[runtime].lab.download.open(input, { signal: controller.signal }).then(
          () => "no error",
          (error: Error) => error.name,
        );
      }, { runtime, id });
      await ticksLog(project.name, runtime, id, "started");
      const leftAt = Date.now();
      await page.evaluate(() => window.dispatchEvent(new Event("abort-now")));
      expect(await result).toBe("AbortError");
      await expectStopped(project.name, runtime, id, leftAt);
    });
  });
}
