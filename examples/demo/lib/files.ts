// The TypeScript twin of internal/files. The tests and the browser use it as well.

export type FileInfo = { filename: string; contentType: string; size: number; sha256: string };

export async function sha256(data: Blob): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", await data.arrayBuffer());
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function describeFile(file: File): Promise<FileInfo> {
  return { filename: file.name, contentType: file.type, size: file.size, sha256: await sha256(file) };
}

/** The content of every generated file, repeated. */
const block = Uint8Array.from({ length: 1 << 16 }, (_, i) => i * 31 + (i >> 8));

/** The content of a generated file. */
export function generate(size: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  for (let at = 0; at < size; at += block.length) bytes.set(block.subarray(0, size - at), at);
  return bytes;
}

type BodyOptions = {
  /** Names this file in the log of the server. Without it, nothing is logged. */
  id: string | undefined;
  size: number;
  signal: AbortSignal;
  /** Called after `size` bytes. It can throw, or wait. */
  end: () => void | Promise<void>;
};

/** Generates a file while it is sent. The log shows when that stops, and why. */
export function createBody({ id, size, signal, end }: BodyOptions): ReadableStream<Uint8Array> {
  const log = (event: string) => id && console.log(`[files] ts ${id} ${event}`);
  log(`started at ${Date.now()}`);
  let sent = 0;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (sent < size) {
          const start = sent % block.length;
          const chunk = block.slice(start, Math.min(start + (32 << 10), start + size - sent));
          sent += chunk.length;
          return controller.enqueue(chunk);
        }
        await end();
        log(`stopped at ${Date.now()} because: end of the file`);
        controller.close();
      },
      cancel() {
        log(`stopped at ${Date.now()} because: ${signal.aborted ? "signal aborted" : "no signal"}`);
      },
    },
    { highWaterMark: 0 },
  );
}
