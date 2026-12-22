import { createServer, type IncomingMessage, request, type ServerResponse } from "node:http";
import { type AddressInfo, connect } from "node:net";

/**
 * Forwards everything to `target`, but ends each event stream after `events` events, like a proxy with a
 * time limit does. `clean` ends the response as if it were complete; otherwise the connection breaks.
 * It breaks a moment after the last event, because a browser drops what the page has not read by then.
 */
export async function startCuttingProxy(target: string, events: number, clean: boolean) {
  const { hostname, port } = new URL(target);

  const forward = (incoming: IncomingMessage, outgoing: ServerResponse) => {
    const { method, url: path, headers } = incoming;
    const upstream = request({ hostname, port, method, path, headers }, (response) => {
      outgoing.writeHead(response.statusCode as number, response.headers);
      if (!response.headers["content-type"]?.startsWith("text/event-stream")) return void response.pipe(outgoing);

      let text = "";
      let cut = false;
      response.setEncoding("utf8").on("data", (chunk) => {
        if (cut) return;
        text += chunk;
        const end = text.split("\n\n", events).join("\n\n").length + 2;
        if (text.split("\n\n").length <= events) return void outgoing.write(chunk);
        cut = true;
        outgoing.write(chunk.slice(0, chunk.length - (text.length - end)));
        if (clean) {
          outgoing.end();
          upstream.destroy();
        } else {
          setTimeout(() => outgoing.destroy(), 1000); // "close" then destroys `upstream`.
        }
      });
      response.on("error", () => {});
    });
    upstream.on("error", () => outgoing.destroy());
    outgoing.on("close", () => upstream.destroy());
    incoming.pipe(upstream);
  };

  const server = createServer(forward);
  // The connection for hot reloading in `next dev`.
  server.on("upgrade", (incoming, socket, head) => {
    const upstream = connect(Number(port), hostname, () => {
      const lines = incoming.rawHeaders.flatMap((name, i, all) => (i % 2 ? [] : [`${name}: ${all[i + 1]}`]));
      upstream.write(`${incoming.method} ${incoming.url} HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n`);
      upstream.write(head);
      upstream.pipe(socket).pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
