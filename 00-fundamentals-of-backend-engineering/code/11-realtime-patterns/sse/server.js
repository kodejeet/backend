#!/usr/bin/env node
/**
 * Lab 11c — Server-Sent Events (SSE).
 *
 * Run: node 11-realtime-patterns/sse/server.js
 * Open: http://localhost:8084
 *
 * SSE is a one-way stream from server to browser over plain HTTP:
 *   Content-Type: text/event-stream
 *   event: tick
 *   data: {"..."}
 *
 * The browser's EventSource reconnects automatically. Proxies must not buffer
 * the stream; nginx needs `proxy_buffering off` or `X-Accel-Buffering: no`.
 */
"use strict";

const http = require("node:http");

const PORT = Number(process.env.PORT || 8084);
const HOST = process.env.HOST || "127.0.0.1";

const clients = new Set();
let eventId = 0;

const page = `<!doctype html><meta charset="utf-8"><title>SSE</title>
<h1>Server-Sent Events</h1>
<p>One HTTP response stays open and pushes text frames. The browser reconnects automatically.</p>
<p>Messages: <strong id="count">0</strong> — last: <span id="last">?</span></p>
<p>Connection state: <strong id="state">connecting</strong></p>
<script>
  let count = 0;
  const source = new EventSource("/events");

  source.addEventListener("open", () => {
    document.getElementById("state").textContent = "open";
  });

  source.addEventListener("tick", (event) => {
    count += 1;
    const data = JSON.parse(event.data);
    document.getElementById("count").textContent = count;
    document.getElementById("last").textContent = data.time;
  });

  source.addEventListener("error", () => {
    document.getElementById("state").textContent = "reconnecting";
  });
</script>`;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);

  if (url.pathname === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": Buffer.byteLength(page) });
    return res.end(page);
  }

  if (url.pathname === "/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      // Tell nginx not to buffer this response.
      "X-Accel-Buffering": "no",
    });

    // Reconnection delay if the connection drops.
    res.write("retry: 3000\n\n");

    const client = { res, timer: null };
    clients.add(client);
    console.log(`[sse] client connected (${clients.size} total)`);

    const send = (event, data) => {
      if (res.writableEnded) return;
      eventId += 1;
      res.write(`id: ${eventId}\nevent: ${event}\ndata: ${JSON.stringify({ ...data, eventId })}\n\n`);
    };

    send("hello", { time: new Date().toISOString(), message: "connected" });

    client.timer = setInterval(() => {
      send("tick", { time: new Date().toISOString() });
    }, 1_000);

    // Comment lines are ignored by EventSource but keep proxies from idling out.
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(": heartbeat\n\n");
    }, 15_000);

    // Listen on the response: the request is complete, but the stream stays
    // open until the client disconnects or the server closes it.
    res.on("close", () => {
      clearInterval(client.timer);
      clearInterval(heartbeat);
      clients.delete(client);
      console.log(`[sse] client disconnected (${clients.size} total)`);
    });
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
});

server.listen(PORT, HOST, () => {
  console.log(`SSE lab on http://${HOST}:${PORT}`);
  console.log("Open the page and watch the stream in DevTools → Network → events.");
});
