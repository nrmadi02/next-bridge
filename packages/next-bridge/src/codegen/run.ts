import { type ChildProcess, spawn } from "node:child_process";

const children = new Set<ChildProcess>();

/** `next dev` can stop at any time, while compiling or downloading takes a while. */
function stopChildren(): void {
  for (const child of children) child.kill();
}

/** Returns stdout. The error for a non-zero exit code has `stderr`, and also contains it in the message. */
export function run(
  command: string,
  args: string[],
  { input = "", ...options }: { cwd: string; env?: NodeJS.ProcessEnv; input?: string },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, options);
    if (children.size === 0) process.on("exit", stopChildren);
    children.add(child);
    const finished = () => {
      children.delete(child);
      if (children.size === 0) process.off("exit", stopChildren);
    };
    const stdout: Buffer[] = [];
    const errors: Buffer[] = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => errors.push(chunk));
    child.on("error", (error) => {
      finished();
      reject(error);
    });
    child.on("close", (code, signal) => {
      finished();
      if (code === 0) return resolve(Buffer.concat(stdout).toString());
      const stderr = Buffer.concat(errors).toString().trim();
      const reason = signal ?? `exit code ${code}`;
      const error = new Error(`next-bridge: "${[command, ...args].join(" ")}" failed (${reason}).\n${stderr}`);
      reject(Object.assign(error, { stderr }));
    });
    // A process that exits early closes its input. The exit code tells why.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
