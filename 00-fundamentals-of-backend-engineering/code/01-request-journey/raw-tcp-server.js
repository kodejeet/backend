#!/usr/bin/env node
/**
 * Lab 01 — The request journey, before any framework.
 *
 * Run:  node 01-request-journey/raw-tcp-server.js
 * Test: curl -v http://localhost:8080/hello?name=kode
 *
 * What to notice:
 *   1. `net.createServer` is the kernel-facing part. Your callback runs only
 *      after the kernel has completed the TCP handshake and `accept()`ed.
 *   2. HTTP is just bytes with a shape: request line, headers, blank line, body.
 *      We parse it by hand here; frameworks do the same thing with more care.
 *   3. The response is also just bytes. `Content-Length` tells the client when
 *      the body ends, so the connection can be reused or closed cleanly.
 */
"use strict";

const net = require("node:net");
const { performance } = require("node:perf_hooks");

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || "127.0.0.1";

function log(...args) {
  console.log(`[${new Date().toISOString()}]`, ...args);
}

const server = net.createServer((socket) => {
  const acceptedAt = performance.now();

  // OBSERVE: these values are the kernel's 5-tuple for this connection.
  // A TCP connection is unique per (src IP, src port, dst IP, dst port, protocol).
  log("accepted", {
    remote: `${socket.remoteAddress}:${socket.remotePort}`,
    local: `${socket.localAddress}:${socket.localPort}`,
    family: socket.remoteFamily,
  });

  socket.setEncoding("utf8");
  socket.setNoDelay(true); // disable Nagle for this lab; responses are tiny.

  let buffer = "";

  socket.on("data", (chunk) => {
    buffer += chunk;

    // HTTP/1.x messages end headers with CRLF CRLF. We do not handle bodies
    // here because this lab only parses GET requests.
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd === -1) return;

    const head = buffer.slice(0, headerEnd);
    const lines = head.split("\r\n");
    const [method, target, version] = lines[0].split(" ");

    const headers = {};
    for (const line of lines.slice(1)) {
      const colon = line.indexOf(":");
      if (colon === -1) continue;
      headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
    }

    const url = new URL(target, `http://${headers.host || `${HOST}:${PORT}`}`);
    const name = url.searchParams.get("name") || "backend engineer";

    log("parsed request", {
      method,
      target,
      version,
      host: headers.host,
      userAgent: headers["user-agent"],
      connection: headers.connection,
      parseTookMs: (performance.now() - acceptedAt).toFixed(2),
    });

    // WHY: a raw response must include status line, headers, blank line, body.
    // Node's `http` module would add Date, Connection, and other headers for us.
    const body = [
      `Hello, ${name}.`,
      "",
      "You reached a raw TCP server.",
      `method=${method} path=${url.pathname}`,
      `remote=${socket.remoteAddress}:${socket.remotePort}`,
      "",
    ].join("\n");

    const response = [
      "HTTP/1.1 200 OK",
      "Content-Type: text/plain; charset=utf-8",
      `Content-Length: ${Buffer.byteLength(body)}`,
      "Cache-Control: no-store",
      "Connection: close",
      "",
      body,
    ].join("\r\n");

    socket.end(response, () => {
      log("response sent", { bytes: Buffer.byteLength(response) });
    });
  });

  socket.on("error", (error) => {
    // PROD: log the error with a request ID, never crash the process for one socket.
    log("socket error", error.message);
  });

  socket.on("close", () => {
    log("connection closed", `${socket.remoteAddress}:${socket.remotePort}`);
  });
});

// WHY: the second argument is the kernel listen backlog. If many clients arrive
// before Node calls accept(), the kernel queues them here (up to somaxconn).
server.listen(PORT, HOST, () => {
  log(`raw TCP server listening on http://${HOST}:${PORT}`);
  log("try: curl -v 'http://localhost:8080/hello?name=kode'");
});

// OBSERVE: while this process is running, inspect the kernel side in another shell:
//   ss -lntp 'sport = :8080'
//   ss -tanp 'sport = :8080'
//   tcpdump -i lo -nn 'tcp port 8080'
