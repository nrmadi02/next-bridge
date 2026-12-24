// Loaded into the servers of the tests with `node --import`. Writes down every request to /api and its response,
// for tests/openapi/exchanges.test.ts. Here, nothing that the tests send can be missed, not even by a browser.
import { appendFileSync } from "node:fs";
import { Server } from "node:http";

const file = process.env.DEMO_EXCHANGES;
/** Of a body. Enough for all JSON of the tests, and for the parts of a form in front of a large file. */
const LIMIT = 2 * 1024 * 1024;

class Body {
  chunks = [];
  size = 0;
  add(chunk, encoding) {
    if (chunk === null || chunk === undefined || typeof chunk === "function") return;
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, typeof encoding === "string" ? encoding : "utf8") : chunk;
    // A copy, because the server can reuse the memory.
    if (this.size < LIMIT) this.chunks.push(Buffer.from(bytes.subarray(0, LIMIT - this.size)));
    this.size += bytes.length;
  }
  toJSON() {
    return { size: this.size, base64: Buffer.concat(this.chunks).toString("base64") };
  }
}

function record(request, response) {
  const [sent, received] = [new Body(), new Body()];
  const { method, url, headers } = request;
  const { push } = request;
  request.push = function (chunk, encoding) {
    sent.add(chunk, encoding);
    return push.call(this, chunk, encoding);
  };
  for (const name of ["write", "end"]) {
    const original = response[name];
    response[name] = function (chunk, ...rest) {
      // `end` can call `write`, but only inside Node, which does not use this function.
      received.add(chunk, rest[0]);
      return original.call(this, chunk, ...rest);
    };
  }
  response.once("close", () => {
    if (!response._header) return; // the client was gone before there was an answer
    // Not `statusCode`, which can still change after the headers were sent.
    const [statusLine, ...lines] = response._header.split("\r\n").filter(Boolean);
    const status = Number(statusLine.split(" ")[1]);
    const responseHeaders = Object.fromEntries(
      lines.map((line) => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]),
    );
    // Not needed for the check, and these are the largest ones.
    if (status >= 400 && sent.size > 100_000) sent.chunks = [];
    if (responseHeaders["content-disposition"]) received.chunks = [];
    const exchange = {
      request: { method, url, headers, body: sent, complete: request.complete },
      response: { status, headers: responseHeaders, body: received, complete: response.writableFinished },
    };
    appendFileSync(file, `${JSON.stringify(exchange)}\n`);
  });
}

if (file) {
  const { emit } = Server.prototype;
  Server.prototype.emit = function (event, request, response, ...rest) {
    if (event === "request" && /^\/api(\/|$)/.test(request.url)) record(request, response);
    return emit.call(this, event, request, response, ...rest);
  };
}
