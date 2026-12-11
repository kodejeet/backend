"use strict";

// A deliberately boring origin server for the proxy benchmark.
//
// Every response carries an explicit Content-Length. That keeps the load
// generator honest: if the origin used chunked encoding, a proxy could change
// the framing and the client would be measuring the wrong bytes.

const http = require("node:http");

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 9100);
const BODY_SIZE = Number(process.env.BODY_SIZE || 128);

const payload = Buffer.alloc(BODY_SIZE, "x");
const health = Buffer.from(JSON.stringify({ ok: true, runtime: "origin" }));

let connections = 0;
let requests = 0;

const server = http.createServer((request, response) => {
  requests += 1;

  if (request.url === "/stats") {
    const body = Buffer.from(JSON.stringify({ connections, requests }));
    response.writeHead(200, {
      "content-type": "application/json",
      "content-length": body.length,
    });
    response.end(body);
    return;
  }

  if (request.url === "/health") {
    response.writeHead(200, {
      "content-type": "application/json",
      "content-length": health.length,
    });
    response.end(health);
    return;
  }

  if (request.url === "/small") {
    response.writeHead(200, {
      "content-type": "text/plain",
      "content-length": payload.length,
    });
    response.end(payload);
    return;
  }

  response.writeHead(404, { "content-type": "text/plain", "content-length": 9 });
  response.end("not found");
});

server.on("connection", () => {
  connections += 1;
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`origin listening on ${HOST}:${PORT}\n`);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    // Keep-alive connections from the proxy would otherwise hold the origin
    // open for the whole shutdown grace period and pollute the next run.
    server.closeAllConnections?.();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  });
}
