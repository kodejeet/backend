#!/usr/bin/env node
/**
 * Lab 10 — HTTP graceful connection shutdown.
 *
 * Run:  node 10-graceful-shutdown/server.js
 * Test:
 *   curl -s localhost:8080/health
 *   curl -s 'localhost:8080/slow?ms=5000' &
 *   kill -TERM <pid>
 *
 * Graceful shutdown means:
 *   1. stop accepting new connections,
 *   2. let in-flight requests finish,
 *   3. tell keep-alive clients not to reuse the connection,
 *   4. force-close after a deadline so a stuck request cannot block deploys.
 */
"use strict";

const http = require("node:http");

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || "127.0.0.1";
const GRACE_MS = Number(process.env.GRACE_MS || 10_000);

const sockets = new Set();
const inFlight = new Set();
let shuttingDown = false;
let forceTimer = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sendJSON(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ...(shuttingDown ? { Connection: "close" } : {}),
    ...extraHeaders,
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  inFlight.add(res);
  res.on("finish", () => inFlight.delete(res));
  res.on("close", () => inFlight.delete(res));

  const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);

  // WHY: during shutdown, a keep-alive client may still send a new request on
  // an existing connection. Reject it with 503 and `Connection: close` so the
  // client retries against another instance.
  if (shuttingDown) {
    return sendJSON(res, 503, { error: "Server is shutting down", retryAfterMs: 1000 }, { "Retry-After": "1" });
  }

  if (url.pathname === "/health") {
    return sendJSON(res, 200, { ok: true, uptimeSeconds: Math.round(process.uptime()) });
  }

  if (url.pathname === "/slow") {
    const ms = Math.min(Math.max(Number(url.searchParams.get("ms") || 5000), 0), 60_000);
    console.log(`[request] slow ${ms}ms started (in-flight=${inFlight.size})`);
    await sleep(ms);
    if (res.destroyed || res.writableEnded) return;
    console.log(`[request] slow ${ms}ms finished`);
    return sendJSON(res, 200, { ok: true, sleptMs: ms });
  }

  sendJSON(res, 200, {
    ok: true,
    message: "Graceful shutdown lab",
    try: ["GET /health", "GET /slow?ms=5000"],
  });
});

server.on("connection", (socket) => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
});

server.listen(PORT, HOST, () => {
  console.log(`Graceful shutdown lab on http://${HOST}:${PORT} (pid ${process.pid})`);
  console.log(`SIGTERM/SIGINT will drain for up to ${GRACE_MS}ms.`);
});

function shutdown(signal) {
  if (shuttingDown) {
    console.log(`[shutdown] ${signal} received again; already draining`);
    return;
  }
  shuttingDown = true;

  console.log(`[shutdown] ${signal} received: stop accepting, drain ${inFlight.size} in-flight request(s)`);

  // Stop accepting new connections. The callback fires when all connections
  // that were active at close time have ended (or after the force timeout).
  server.close((error) => {
    if (forceTimer) clearTimeout(forceTimer);
    if (error) {
      console.error("[shutdown] server.close error:", error.message);
      process.exitCode = 1;
    }
    console.log(process.exitCode ? "[shutdown] forced exit" : "[shutdown] complete");
    process.exit(process.exitCode || 0);
  });

  // Node 18.2+: close idle keep-alive sockets immediately, but keep active ones.
  server.closeIdleConnections?.();

  // WHY: `server.close()` waits for active connections. A client that never
  // finishes would block the deploy forever, so enforce a deadline.
  forceTimer = setTimeout(() => {
    console.error(`[shutdown] grace period expired; force-closing ${sockets.size} socket(s)`);
    // Closing the last socket can unblock the normal close callback first.
    // Record the failed drain before destroying the connection.
    process.exitCode = 1;
    for (const socket of sockets) socket.destroy();
    // Give close callbacks one tick, then exit even if something is stuck.
    setTimeout(() => process.exit(1), 50);
  }, GRACE_MS);
  forceTimer.unref();

  // Optional: tell the load balancer to stop sending traffic *before* this
  // signal arrives. See README for the Kubernetes preStop pattern.
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

// OBSERVE: keep-alive connections make shutdown trickier. Test with:
//   curl -v --keepalive-time 60 localhost:8080/health
//   ss -tanp 'sport = :8080'
// Then send SIGTERM and watch the server drain.
