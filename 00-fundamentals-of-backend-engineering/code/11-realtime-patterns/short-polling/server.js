#!/usr/bin/env node
/**
 * Lab 11a — Short polling.
 *
 * Run: node 11-realtime-patterns/short-polling/server.js
 * Open: http://localhost:8082
 *
 * The client asks "anything new?" every 2 seconds. Simple, but most requests
 * are empty and latency is bounded by the interval.
 */
"use strict";

const http = require("node:http");

const PORT = Number(process.env.PORT || 8082);
const HOST = process.env.HOST || "127.0.0.1";

let version = 1;
let updatedAt = new Date().toISOString();

setInterval(() => {
  version += 1;
  updatedAt = new Date().toISOString();
}, 5_000).unref();

const page = `<!doctype html><meta charset="utf-8"><title>Short polling</title>
<h1>Short polling</h1>
<p>Every 2 seconds the page calls <code>/api/status</code>, even when nothing changed.</p>
<p>Server version: <strong id="version">?</strong> — last update: <span id="updated">?</span></p>
<p>Requests sent: <strong id="requests">0</strong></p>
<script>
  let requests = 0;
  async function poll() {
    requests += 1;
    document.getElementById("requests").textContent = requests;
    try {
      const response = await fetch("/api/status", { cache: "no-store" });
      const data = await response.json();
      document.getElementById("version").textContent = data.version;
      document.getElementById("updated").textContent = data.updatedAt;
    } catch (error) {
      console.error(error);
    }
  }
  poll();
  setInterval(poll, 2000);
</script>`;

const server = http.createServer((req, res) => {
  if (req.url === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": Buffer.byteLength(page) });
    return res.end(page);
  }

  if (req.url === "/api/status") {
    const body = JSON.stringify({ version, updatedAt, polledAt: new Date().toISOString() });
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store",
    });
    return res.end(body);
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
});

server.listen(PORT, HOST, () => {
  console.log(`Short polling lab on http://${HOST}:${PORT}`);
  console.log("The server changes version every 5s; the client polls every 2s.");
});
