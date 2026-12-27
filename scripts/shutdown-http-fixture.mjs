/**
 * Child process for the SIGTERM test. keepAliveTimeout 0 matches a socket
 * that never idle-expires. The interval stands in for a ref'd pg pool.
 */
import http from "node:http";
import { installHttpShutdown } from "../src/lib/shutdown.ts";

const pin = setInterval(() => {}, 60_000);
installHttpShutdown({
  closeResources() {
    clearInterval(pin);
  },
});
// Stands in for srvx: a handler that destroys every socket and then does not exit.
// listen() must drop it, or a hung request would end immediately.
process.on("SIGTERM", () => {
  server?.closeAllConnections();
});
process.on("SIGINT", () => {
  server?.closeAllConnections();
});

const server = http.createServer((req, res) => {
  const url = req.url ?? "/";
  if (url.startsWith("/slow")) return;
  if (url.startsWith("/events")) {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    res.write(": hello\n\n");
    const ping = setInterval(() => {
      res.write(": ping\n\n");
    }, 500);
    res.on("close", () => clearInterval(ping));
    return;
  }
  res.writeHead(200, { "content-type": "text/plain" });
  res.end("ok");
});
server.keepAliveTimeout = 0;
server.listen(0, "127.0.0.1", () => {
  const addr = server.address();
  const port = addr && typeof addr === "object" ? addr.port : 0;
  process.stdout.write(`ready ${port}\n`);
});
