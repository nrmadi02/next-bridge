// Loaded into the servers of the tests with `node --import`. Writes down every HTTP request that arrives,
// before Next.js sees it, so a test can prove which calls use HTTP.
import { appendFileSync } from "node:fs";
import { Server } from "node:http";

const file = process.env.DEMO_REQUEST_LOG;
const { emit } = Server.prototype;
if (file) {
  Server.prototype.emit = function (event, request, ...rest) {
    if (event === "request") appendFileSync(file, `${request.headers["x-request-id"] ?? "-"} ${request.method} ${request.url}\n`);
    return emit.call(this, event, request, ...rest);
  };
}
