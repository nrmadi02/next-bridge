// Reads the output of "next-go-bridge routes --json", and fails if an operation has no guard.
import { json } from "node:stream/consumers";

/** Everyone can call these, or their handler checks the caller in another way. */
const withoutGuard = ["session.login", "session.logout"];

const operations = await json(process.stdin);
for (const { operation, guard, file, line } of operations) {
  if (guard === null && !withoutGuard.includes(operation)) {
    console.error(`${file}:${line}: ${operation} has no guard`);
    process.exitCode = 1;
  }
}
