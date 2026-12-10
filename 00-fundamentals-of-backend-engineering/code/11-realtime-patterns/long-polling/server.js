#!/usr/bin/env node
/**
 * Lab 11b — Long polling.
 *
 * Run: node 11-realtime-patterns/long-polling/server.js
 * Open: http://localhost:8083
 *
 * The client sends a request and the server holds it open until there is new
 * data or a timeout. This gives lower latency than short polling, at the cost
 * of holding many idle connections (and dealing with proxy timeouts).
 */
"use strict";

const http = require("node:http");

const PORT = Number(process.env.PORT || 8083);
const HOST = process.env.HOST || "127.0.0.1";
const HOLD_MS = Number(process.env.HOLD_MS || 25_000);

let version = 1;
let updatedAt = new Date().toISOString();
const waiters = new Set();

function payload() {
  return { version, updatedAt };
}

function respond(waiter, note = "update") {
  if (waiter.done) return;
  waiter.done = true;
  clearTimeout(waiter.timer);
  waiters.delete(waiter);

  if (waiter.res.writableEnded) return;
  const body = JSON.stringify({ ...payload(), note });
  waiter.res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  waiter.res.end(body);
}

setInterval(() => {
  version += 1;
  updatedAt = new Date().toISOString();
  console.log(`[update] version=${version}, releasing ${waiters.size} waiter(s)`);
  for (const waiter of [...waiters]) respond(waiter, "update");
}, 5_000).unref();

const page = `<!doctype html><meta charset="utf-8"><title>Long polling</title>
<h1>Long polling</h1>
<p>The request stays open until the server has news (or 25s pass).</p>
<p>Server version: <strong id="version">?</strong> — last update: <span id="updated">?</span></p>
<p>Requests sent: <strong id="requests">0</strong> — last wait: <strong id="wait">?</strong></p>
<script>
  let since = 0;
  let requests = 0;

  async function loop() {
    requests += 1;
    document.getElementById("requests").textContent = requests;
    const started = performance.now();
    try {
      const response = await fetch("/api/updates?since=" + since, { cache: "no-store" });
      const data = await response.json();
      since = data.version;
      document.getElementById("version").textContent = data.version;
      document.getElementById("updated").textContent = data.updatedAt;
      document.getElementById("wait").textContent = Math.round(performance.now() - started) + "ms (" + data.note + ")";
    } catch (error) {
      console.error(error);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    loop();
  }

  loop();
</script>`;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);

  if (url.pathname === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": Buffer.byteLength(page) });
    return res.end(page);
  }

  if (url.pathname === "/api/updates") {
    const since = Number(url.searchParams.get("since") || 0);

    // If the client is behind, answer immediately.
    if (version > since) {
      const body = JSON.stringify({ ...payload(), note: "immediate" });
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
        "Cache-Control": "no-store",
      });
      return res.end(body);
    }

    const waiter = { res, done: false, timer: null };
    waiter.timer = setTimeout(() => respond(waiter, "timeout"), HOLD_MS);
    waiters.add(waiter);
    console.log(`[hold] since=${since}, waiters=${waiters.size}`);

    // If the client disconnects, remove the waiter so we do not write to a
    // dead socket or leak memory. Listen on the response: the request body is
    // already complete, but the response may stay open for a long time.
    res.on("close", () => {
      clearTimeout(waiter.timer);
      waiters.delete(waiter);
    });
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
});

server.listen(PORT, HOST, () => {
  console.log(`Long polling lab on http://${HOST}:${PORT}`);
  console.log(`Holding requests for up to ${HOLD_MS}ms; updates every 5s.`);
});
