import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

/** The owner must call `hold` more often than this. */
const STALE_AFTER = 10_000;

type Owner = {
  pid: number;
  /** A process id says nothing in another container that uses the same folder. */
  host: string;
  id: string;
  /** Whether the owner has generated the code at least once, or tried to. */
  ready: boolean;
};

/**
 * Makes sure that only one process watches an app. The owner is gone if its process is, or if it
 * stopped refreshing the file, since another process can get the same id later.
 */
export class Lock {
  private readonly owner: Owner = { pid: process.pid, host: hostname(), id: randomUUID(), ready: false };

  constructor(private readonly file: string) {}

  /**
   * Takes the lock if it is free, or refreshes it. If two processes take a stale lock at the same
   * time, the first one finds out here that it lost it.
   */
  hold(): "taken" | "kept" | false {
    const current = this.read();
    if (current?.owner?.id === this.owner.id) {
      const now = new Date();
      utimesSync(this.file, now, now);
      return "kept";
    }
    if (current) {
      if (!isStale(current)) return false;
      rmSync(this.file, { force: true });
    }
    this.owner.ready = false;
    // Not recursive: the folder of the app may have been deleted.
    try {
      mkdirSync(dirname(this.file));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    try {
      writeFileSync(this.file, JSON.stringify(this.owner), { flag: "wx" });
      return "taken";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
  }

  markReady(): void {
    if (this.owner.ready || this.read()?.owner?.id !== this.owner.id) return;
    this.owner.ready = true;
    writeFileSync(this.file, JSON.stringify(this.owner));
  }

  /** Whether the current owner, in any process, is ready. */
  isReady(): boolean {
    return this.read()?.owner?.ready ?? false;
  }

  release(): void {
    if (this.read()?.owner?.id === this.owner.id) rmSync(this.file, { force: true });
  }

  /** `owner` is undefined while another process is writing the file. */
  private read(): { owner?: Owner; age: number } | undefined {
    try {
      const age = Date.now() - statSync(this.file).mtimeMs;
      const text = readFileSync(this.file, "utf8");
      try {
        return { owner: JSON.parse(text), age };
      } catch {
        return { age };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }
}

function isStale({ owner, age }: { owner?: Owner; age: number }): boolean {
  if (age > STALE_AFTER) return true;
  if (!owner || owner.host !== hostname()) return false;
  // In a container, the same id is often used again after a restart.
  if (owner.pid === process.pid) return age > process.uptime() * 1000;
  return !isRunning(owner.pid);
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Otherwise it exists, but belongs to another user.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
