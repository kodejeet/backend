#!/usr/bin/env node
/**
 * Lab 06 — WebSocket from the wire up, no `ws` dependency.
 *
 * Run:  node 06-websocket/server.js
 * Open: http://localhost:8081
 *
 * A WebSocket starts as an HTTP/1.1 request with `Upgrade: websocket`. If the
 * server agrees, it returns `101 Switching Protocols`; after that, both sides
 * exchange binary frames over the same TCP connection.
 *
 * This lab implements the handshake, frame parser, masking, ping/pong, and a
 * broadcast. It does not implement fragmentation or permessage-deflate; those
 * are noted where relevant.
 */
"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const PORT = Number(process.env.PORT || 8081);
const HOST = process.env.HOST || "127.0.0.1";
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_FRAME_BYTES = 1024 * 1024; // 1 MiB, for the lab only

const clients = new Set();
const clientPage = fs.readFileSync(path.join(__dirname, "client.html"));

// ---------------------------------------------------------------------------
// Frame helpers
// ---------------------------------------------------------------------------

function encodeFrame(opcode, payload = Buffer.alloc(0)) {
  const length = payload.length;
  let header;

  if (length < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode; // FIN + opcode
    header[1] = length;
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }

  // Server-to-client frames are NOT masked. Client-to-server frames MUST be.
  return Buffer.concat([header, payload]);
}

function send(client, opcode, data) {
  if (client.socket.destroyed || !client.socket.writable) return;
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
  client.socket.write(encodeFrame(opcode, payload));
}

function close(client, code = 1000, reason = "") {
  const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
  payload.writeUInt16BE(code, 0);
  payload.write(reason, 2);
  send(client, 0x8, payload);
  client.socket.end();
  clients.delete(client);
}

function broadcast(text, except = null) {
  for (const client of clients) {
    if (client === except) continue;
    send(client, 0x1, text);
  }
}

// ---------------------------------------------------------------------------
// Frame parser
// ---------------------------------------------------------------------------

function handleFrame(client, { fin, opcode, payload }) {
  if (!fin) {
    // PROD: buffer continuation frames (opcode 0x0) until FIN. We keep the lab
    // small and reject fragmented messages.
    close(client, 1003, "Fragmented messages are not supported in this lab");
    return;
  }

  switch (opcode) {
    case 0x1: {
      const text = payload.toString("utf8");
      console.log(`[${client.id}] text: ${text}`);
      // Echo back to the sender and broadcast to everyone else.
      send(client, 0x1, `echo: ${text}`);
      broadcast(`[${client.id}] ${text}`, client);
      break;
    }
    case 0x2:
      console.log(`[${client.id}] binary frame (${payload.length} bytes)`);
      send(client, 0x1, `received ${payload.length} binary bytes`);
      break;
    case 0x8: {
      const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
      const reason = payload.length > 2 ? payload.subarray(2).toString("utf8") : "";
      console.log(`[${client.id}] close code=${code} reason=${reason}`);
      close(client, 1000, "");
      break;
    }
    case 0x9:
      // Ping must be answered with a pong containing the same payload.
      send(client, 0xA, payload);
      break;
    case 0xA:
      client.alive = true;
      break;
    default:
      close(client, 1003, `Unsupported opcode ${opcode}`);
  }
}

function processBuffer(client) {
  // WHY: TCP is a stream, not a message protocol. A single `data` event may
  // contain half a frame, one frame, or several frames. Keep a buffer and
  // parse only complete frames.
  while (true) {
    const buffer = client.buffer;
    if (buffer.length < 2) return;

    const first = buffer[0];
    const second = buffer[1];
    const fin = (first & 0x80) !== 0;
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let offset = 2;

    if (length === 126) {
      if (buffer.length < 4) return;
      length = buffer.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buffer.length < 10) return;
      const big = buffer.readBigUInt64BE(2);
      if (big > BigInt(MAX_FRAME_BYTES)) {
        close(client, 1009, "Frame too large");
        return;
      }
      length = Number(big);
      offset = 10;
    }

    if (length > MAX_FRAME_BYTES) {
      close(client, 1009, "Frame too large");
      return;
    }

    // RFC 6455: every client-to-server frame MUST be masked.
    if (!masked) {
      close(client, 1002, "Client frames must be masked");
      return;
    }

    if (buffer.length < offset + 4 + length) return;

    const mask = buffer.subarray(offset, offset + 4);
    offset += 4;

    const payload = Buffer.allocUnsafe(length);
    for (let i = 0; i < length; i += 1) {
      payload[i] = buffer[offset + i] ^ mask[i % 4];
    }

    client.buffer = buffer.subarray(offset + length);
    handleFrame(client, { fin, opcode, payload });
  }
}

// ---------------------------------------------------------------------------
// HTTP + upgrade
// ---------------------------------------------------------------------------

const server = http.createServer((req, res) => {
  if (req.url === "/" || req.url === "/index.html") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": clientPage.length });
    return res.end(clientPage);
  }
  if (req.url === "/health") {
    const body = JSON.stringify({ ok: true, clients: clients.size });
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
    return res.end(body);
  }
  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
});

server.on("upgrade", (req, socket, head) => {
  const key = req.headers["sec-websocket-key"];
  const version = req.headers["sec-websocket-version"];
  const upgrade = (req.headers.upgrade || "").toLowerCase();

  if (upgrade !== "websocket" || !key || version !== "13") {
    socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    socket.destroy();
    return;
  }

  // OBSERVE: this is the entire handshake. The accept value is
  // base64(SHA1(key + GUID)), proving the server understood WebSocket.
  const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "\r\n",
    ].join("\r\n")
  );

  const client = {
    id: crypto.randomBytes(3).toString("hex"),
    socket,
    buffer: head && head.length ? Buffer.from(head) : Buffer.alloc(0),
    alive: true,
  };
  clients.add(client);
  console.log(`[${client.id}] connected (${clients.size} total)`);

  socket.on("data", (chunk) => {
    client.buffer = Buffer.concat([client.buffer, chunk]);
    processBuffer(client);
  });

  socket.on("error", (error) => {
    console.error(`[${client.id}] socket error: ${error.message}`);
  });

  socket.on("close", () => {
    clients.delete(client);
    console.log(`[${client.id}] disconnected (${clients.size} total)`);
  });

  // If the client sent bytes after the handshake, parse them now.
  if (client.buffer.length) processBuffer(client);
});

// WHY: idle TCP connections can be silently dropped by NATs/proxies. A ping
// every 30s detects dead peers and keeps middleboxes from expiring the flow.
const heartbeat = setInterval(() => {
  for (const client of clients) {
    if (client.alive === false) {
      console.log(`[${client.id}] heartbeat missed; terminating`);
      client.socket.destroy(); // HTTP upgrade gives us a raw TCP socket.
      clients.delete(client);
      continue;
    }
    client.alive = false;
    send(client, 0x9, Buffer.from("ping"));
  }
}, 30_000);
heartbeat.unref();

server.listen(PORT, HOST, () => {
  console.log(`WebSocket lab on http://${HOST}:${PORT}`);
  console.log("Open the page, send a message, and watch the server log.");
});

// OBSERVE: with nginx in front, the upgrade must be forwarded explicitly:
//   proxy_http_version 1.1;
//   proxy_set_header Upgrade $http_upgrade;
//   proxy_set_header Connection "upgrade";
// Without that, nginx strips the Upgrade header and the handshake fails.
