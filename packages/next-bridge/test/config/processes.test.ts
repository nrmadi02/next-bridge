import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { Lock } from "../../src/config/lock";
import { edit, removeTemporaryFolders, temporaryFolder } from "../codegen/helpers";
import {
  DEV,
  type Running,
  createGoApp,
  createTsApp,
  exited,
  generated,
  installPackage,
  loadConfig,
  removePackage,
  run,
  start,
  stopProcesses,
  until,
} from "./helpers";

const blog = "internal/blog/blog.go";

beforeAll(installPackage, 60_000);

afterAll(async () => {
  stopProcesses();
  await Promise.all([removePackage(), removeTemporaryFolders()]);
});

describe("Lock", () => {
  const createLock = async (owner?: object, age = 0) => {
    const file = join(await temporaryFolder(), ".next-bridge/watch.lock");
    if (owner) {
      await mkdir(join(file, ".."));
      await writeFile(file, JSON.stringify(owner));
      const time = new Date(Date.now() - age);
      await utimes(file, time, time);
    }
    return { file, lock: new Lock(file) };
  };
  const deadPid = async () => {
    const other = start(["-e", ""], process.cwd());
    await exited(other);
    return other.child.pid!;
  };
  const alive = process.ppid;

  it("has one owner, and can be released", async () => {
    const { file, lock } = await createLock();
    const other = new Lock(file);
    expect([lock.hold(), other.hold(), lock.hold()]).toEqual(["taken", false, "kept"]);
    expect(other.isReady()).toBe(false);
    other.markReady();
    expect(other.isReady()).toBe(false);
    lock.markReady();
    expect(other.isReady()).toBe(true);
    other.release();
    expect(lock.hold()).toBe("kept");
    lock.release();
    expect(existsSync(file)).toBe(false);
    expect(other.hold()).toBe("taken");
  });

  it("is free if the process is gone", async () => {
    const { lock } = await createLock({ pid: await deadPid(), host: hostname(), id: "x", ready: true });
    expect(lock.hold()).toBe("taken");
    expect(lock.isReady()).toBe(false);
  });

  it("is free if another process got the same id", async () => {
    const owner = { pid: alive, host: hostname(), id: "x", ready: true };
    expect((await createLock(owner, 1_000)).lock.hold()).toBe(false);
    expect((await createLock(owner, 60_000)).lock.hold()).toBe("taken");
  });

  it("is free if this process got the same id", async () => {
    const owner = { pid: process.pid, host: hostname(), id: "x", ready: true };
    const uptime = process.uptime() * 1000;
    expect((await createLock(owner)).lock.hold()).toBe(false);
    expect((await createLock(owner, uptime + 1_000)).lock.hold()).toBe("taken");
  });

  it("does not check the process id of another machine", async () => {
    const owner = { pid: await deadPid(), host: "another-container", id: "x", ready: true };
    expect((await createLock(owner)).lock.hold()).toBe(false);
    expect((await createLock(owner, 60_000)).lock.hold()).toBe("taken");
  });

  it("notices that it was lost", async () => {
    const { file, lock } = await createLock();
    lock.hold();
    await rm(file);
    expect(new Lock(file).hold()).toBe("taken");
    expect(lock.hold()).toBe(false);
  });

  it("is free if the file stayed empty", async () => {
    const { file, lock } = await createLock();
    await mkdir(join(file, ".."));
    await writeFile(file, "");
    expect(lock.hold()).toBe(false);
    await utimes(file, new Date(0), new Date(0));
    expect(lock.hold()).toBe("taken");
  });

  it("does not create the folder of a deleted app", async () => {
    const { file, lock } = await createLock();
    await rm(join(file, "../.."), { recursive: true });
    expect(() => lock.hold()).toThrow("ENOENT");
  });
});

const lockOf = (root: string) => join(root, ".next-bridge/watch.lock");
const ownerOf = (root: string): { pid: number; ready: boolean } | undefined => {
  try {
    return JSON.parse(readFileSync(lockOf(root), "utf8"));
  } catch {
    return undefined;
  }
};

describe("processes", { timeout: 300_000, concurrent: true }, () => {
  it("has one watcher for several processes, and another one takes over", async () => {
    const root = await createGoApp();
    const processes = [1, 2, 3].map(() => loadConfig(root, DEV, { stay: true }));
    await Promise.all(processes.map((next) => until(() => next.output().includes("loaded"), next.output)));
    // All of them waited for the code.
    expect(await generated(root)).toContain("title: string");

    let left = processes;
    for (const [index, signal] of (["SIGKILL", "SIGTERM"] as const).entries()) {
      const { pid } = ownerOf(root)!;
      const owner = left.find(({ child }) => child.pid === pid)!;
      left = left.filter((next) => next !== owner);
      owner.child.kill(signal);
      await exited(owner);
      await until(() => left.some(({ child }) => child.pid === ownerOf(root)?.pid && ownerOf(root)?.ready));
      await edit(root, blog, index === 0 ? 'json:"title"' : 'json:"title0"', `json:"title${index}"`);
      await until(async () => (await generated(root)).includes(`title${index}: string`));
    }
    expect(left).toHaveLength(1);
    expect(processes.map(({ output }) => output())).toEqual(Array(3).fill('loaded {"basePath":""}\n'));
  });

  it("generates again after .next-bridge is deleted", async () => {
    const root = await createTsApp({ "next.config.mjs": `import { withNextBridge } from "next-go-bridge/config";\nexport default withNextBridge();` });
    const next = loadConfig(root, DEV, { stay: true });
    await until(() => next.output().includes("loaded"), next.output);
    await rm(join(root, ".next-bridge"), { recursive: true });
    await until(async () => (await generated(root)).includes("post: {"));
    await until(() => ownerOf(root)?.pid === next.child.pid);
  });

  it("does not keep a process alive that only loads the config", async () => {
    const root = await createGoApp();
    const next = loadConfig(root, DEV);
    expect(await exited(next), next.output()).toBe(0);
    expect(await generated(root)).toContain("title: string");
    expect(existsSync(lockOf(root))).toBe(false);
  });

  it("starts with an error in the code", async () => {
    const root = await createGoApp();
    await edit(root, blog, "Title     string", "Title     Missing");
    const next = loadConfig(root, DEV, { stay: true });
    await until(() => next.output().includes("loaded"), next.output);
    expect(next.output()).toContain("undefined: Missing");
    await edit(root, blog, "Title     Missing", "Title     string");
    await until(async () => (await generated(root)).includes("title: string"));
  });
});

describe("next dev", { timeout: 300_000, concurrent: true }, () => {
  /** The process and everything below it, with their commands. */
  async function processesOf(pid: number): Promise<number[]> {
    const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid="]);
    const rows = stdout.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
    const below = (parent: number): number[] => [
      parent,
      ...rows.filter(([, ppid]) => ppid === parent).flatMap(([child]) => below(child!)),
    ];
    return below(pid);
  }
  const isRunning = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };

  async function nextDev(root: string): Promise<Running> {
    const next = start([join(root, "node_modules/next/dist/bin/next"), "dev", "-p", "0", root], join(root, ".."));
    // The lock of a process that was killed is still there at first.
    const isReady = (owner = ownerOf(root)) => owner?.ready && isRunning(owner.pid);
    await until(() => next.output().includes("Ready in") && isReady(), next.output);
    return next;
  }

  it("stops a download when next build is stopped, and says what it waits for", async () => {
    const root = await createGoApp();
    await run("go", ["-C", root, "mod", "edit", "-require=example.com/slow@v1.0.0"]);
    // Accepts connections, but never answers.
    const proxy = createServer(() => {});
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void (proxy.closeAllConnections(), proxy.close()));
    const env = {
      GOMODCACHE: await temporaryFolder(),
      GOPROXY: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
      GONOSUMDB: "*",
    };
    const next = start([join(root, "node_modules/next/dist/bin/next"), "build", root], join(root, ".."), env);
    await until(() => next.output().includes(`still waiting for "go `), next.output);
    const pids = await processesOf(next.child.pid!);
    expect(pids.length).toBeGreaterThan(1);
    next.child.kill("SIGTERM");
    await until(() => !pids.some(isRunning));
  });

  it.each(["SIGINT", "SIGTERM"] as const)("leaves no process behind after %s, also during a scan", async (signal) => {
    const root = await createGoApp();
    const next = await nextDev(root);
    expect(await generated(root)).toContain("title: string");
    expect(ownerOf(root)?.pid).not.toBe(next.child.pid);

    await edit(root, blog, 'json:"title"', 'json:"headline"');
    await until(async () => (await generated(root)).includes("headline: string"), next.output);

    const processes = new Set(await processesOf(next.child.pid!));
    // The scanner and the go commands that it starts.
    await edit(root, blog, 'json:"headline"', 'json:"subject"');
    for (let index = 0; index < 5; index++) for (const pid of await processesOf(next.child.pid!)) processes.add(pid);
    next.child.kill(signal);
    await exited(next);
    await until(() => ![...processes].some(isRunning), next.output);

    // Next kills its server after a short time, so the lock can still be there. It must not matter.
    const again = await nextDev(root);
    expect(await generated(root)).toContain("subject: string");
    again.child.kill(signal);
    await exited(again);
  });
});
