"use strict";

// An HTTP/1.1 server built directly on net.Server.
//
// This file intentionally does not use node:http. The goal is to see the
// protocol: bytes arrive on a socket, we find the header boundary, parse it,
// frame a response with Content-Length, and keep the connection alive.

const net = require("node:net");
const { createHash } = require("node:crypto");

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 8080);
const MAX_HEADER_BYTES = Number(process.env.MAX_HEADER_BYTES || 16 * 1024);
const KEEP_ALIVE_TIMEOUT_MS = Number(process.env.KEEP_ALIVE_TIMEOUT_MS || 5000);
const MAX_REQUESTS_PER_CONNECTION = Number(process.env.MAX_REQUESTS_PER_CONNECTION || 1000);
const SHUTDOWN_GRACE_MS = Number(process.env.SHUTDOWN_GRACE_MS || 5000);
const LOG_REQUESTS = process.env.LOG_REQUESTS === "1";

const SERVER_NAME = "node-http-from-scratch/1.0";
const STARTED_AT = Date.now();

const STATUS_TEXT = {
  200: "OK",
  304: "Not Modified",
  400: "Bad Request",
  404: "Not Found",
  405: "Method Not Allowed",
  408: "Request Timeout",
  413: "Payload Too Large",
  431: "Request Header Fields Too Large",
  500: "Internal Server Error",
};

const ROUTES = [
  "GET /",
  "GET /health",
  "GET /api/books?limit=&offset=",
  "GET /api/books/:id",
  "GET /api/echo",
  "GET /api/slow?ms=",
  "HEAD <any GET route>",
];

const BOOKS = Object.freeze([
  { id: 1, title: "Eloquent JavaScript", author: "Marijn Haverbeke", year: 2018 },
  { id: 2, title: "You Don't Know JS", author: "Kyle Simpson", year: 2015 },
  { id: 3, title: "Designing Data-Intensive Applications", author: "Martin Kleppmann", year: 2017 },
  { id: 4, title: "Operating Systems: Three Easy Pieces", author: "Remzi Arpaci-Dusseau", year: 2018 },
  { id: 5, title: "Systems Performance", author: "Brendan Gregg", year: 2020 },
]);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function log(level, message, fields = {}) {
  process.stdout.write(
    `${JSON.stringify({ time: new Date().toISOString(), level, message, ...fields })}\n`,
  );
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function jsonResponse(status, data, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(data));
  return {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
    body,
  };
}

function textResponse(status, value, extraHeaders = {}) {
  const body = Buffer.from(value);
  return {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
    body,
  };
}

function makeEtag(body) {
  const digest = createHash("sha1").update(body).digest("base64url").slice(0, 16);
  return `"${digest}"`;
}

function clampInt(value, fallback, min, max, field) {
  if (value === null) return fallback;
  if (!/^\d+$/.test(value)) {
    throw new HttpError(400, `${field} must be a non-negative integer`);
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new HttpError(400, `${field} must be between ${min} and ${max}`);
  }
  return number;
}

// ---------------------------------------------------------------------------
// Request parsing
// ---------------------------------------------------------------------------

function parseRequestHead(head) {
  const lines = head.split("\r\n");
  const requestLine = lines.shift();

  // method SP request-target SP HTTP-version
  const match = /^([A-Z]+) (\S+) HTTP\/(1\.[01])$/.exec(requestLine);
  if (!match) throw new HttpError(400, "Malformed request line");

  const [, method, target, version] = match;
  if (!target.startsWith("/")) throw new HttpError(400, "Only origin-form targets are supported");

  const headers = Object.create(null);
  for (const line of lines) {
    if (!line) continue;
    const separator = line.indexOf(":");
    if (separator <= 0) throw new HttpError(400, "Malformed header");

    const name = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (!/^[!#$%&'*+\-.^_`|~0-9a-z]+$/.test(name)) {
      throw new HttpError(400, "Malformed header name");
    }

    headers[name] = headers[name] === undefined ? value : `${headers[name]}, ${value}`;
  }

  if (headers["transfer-encoding"] !== undefined) {
    throw new HttpError(400, "Transfer-Encoding is not supported");
  }

  let hasBody = false;
  if (headers["content-length"] !== undefined) {
    if (!/^\d+$/.test(headers["content-length"])) {
      throw new HttpError(400, "Invalid Content-Length");
    }
    hasBody = Number(headers["content-length"]) > 0;
  }

  const connection = (headers.connection || "").toLowerCase();
  const allowedMethod = method === "GET" || method === "HEAD";
  const keepAlive =
    allowedMethod &&
    (version === "1.1" ? connection !== "close" : connection === "keep-alive");

  return { method, target, version, headers, hasBody, keepAlive };
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

async function route(request) {
  const url = new URL(request.target, `http://${request.headers.host || "localhost"}`);
  const pathname = url.pathname;

  if (request.method !== "GET" && request.method !== "HEAD") {
    return jsonResponse(405, { error: "Method not allowed" }, { Allow: "GET, HEAD" });
  }

  if (pathname === "/") {
    return jsonResponse(200, {
      name: "http-server-capstone",
      runtime: "node",
      routes: ROUTES,
    });
  }

  if (pathname === "/health") {
    return jsonResponse(200, {
      ok: true,
      uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
    });
  }

  if (pathname === "/api/books") {
    const limit = clampInt(url.searchParams.get("limit"), 10, 1, 50, "limit");
    const offset = clampInt(url.searchParams.get("offset"), 0, 0, 10000, "offset");
    const data = BOOKS.slice(offset, offset + limit);
    return jsonResponse(200, {
      data,
      pagination: { total: BOOKS.length, limit, offset },
    });
  }

  const bookMatch = /^\/api\/books\/(\d+)$/.exec(pathname);
  if (bookMatch) {
    const id = Number(bookMatch[1]);
    const book = BOOKS.find((item) => item.id === id);
    if (!book) return jsonResponse(404, { error: "Book not found" });
    return jsonResponse(200, { data: book });
  }

  if (pathname === "/api/echo") {
    return jsonResponse(200, {
      method: request.method,
      path: pathname,
      query: Object.fromEntries(url.searchParams),
      headers: request.headers,
    });
  }

  if (pathname === "/api/slow") {
    const ms = clampInt(url.searchParams.get("ms"), 100, 0, 5000, "ms");
    await new Promise((resolve) => setTimeout(resolve, ms));
    return jsonResponse(200, { ok: true, sleptMs: ms });
  }

  return jsonResponse(404, { error: "Not found" });
}

function applyEtag(request, response) {
  if (response.status !== 200 || response.body.length === 0) return response;

  const etag = makeEtag(response.body);
  const headers = { ...response.headers, ETag: etag };
  const ifNoneMatch = request.headers["if-none-match"];

  if (ifNoneMatch === etag || ifNoneMatch === "*") {
    return {
      status: 304,
      headers: { ETag: etag, "Cache-Control": "no-store" },
      body: Buffer.alloc(0),
    };
  }

  return { ...response, headers };
}

// ---------------------------------------------------------------------------
// Connection state and response writing
// ---------------------------------------------------------------------------

const connections = new Set();
let nextConnectionId = 1;
let activeRequests = 0;
let shuttingDown = false;

function writeResponse(state, request, response, keepAlive) {
  const fullBody = response.body || Buffer.alloc(0);
  const body = request.method === "HEAD" ? Buffer.alloc(0) : fullBody;

  const headers = {
    Date: new Date().toUTCString(),
    Server: SERVER_NAME,
    "Content-Length": response.status === 304 ? undefined : String(fullBody.length),
    Connection: keepAlive ? "keep-alive" : "close",
    "X-Request-Id": `${state.id}-${state.requests}`,
    ...response.headers,
  };

  let head = `HTTP/1.1 ${response.status} ${STATUS_TEXT[response.status] || "Unknown"}\r\n`;
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && value !== null) head += `${name}: ${value}\r\n`;
  }
  head += "\r\n";

  const payload = Buffer.concat([Buffer.from(head, "latin1"), body]);
  if (!state.socket.destroyed && state.socket.writable) {
    state.socket.write(payload);
  }

  if (!keepAlive) state.socket.end();
}

function writeError(state, status, message, close = true) {
  const response = jsonResponse(status, { error: message });
  writeResponse(
    state,
    { method: "GET", headers: {} },
    response,
    close ? false : true,
  );
}

async function handleRequest(state, request) {
  const startedAt = process.hrtime.bigint();
  let response;

  try {
    response = applyEtag(request, await route(request));
  } catch (error) {
    if (error instanceof HttpError) {
      response = jsonResponse(error.status, { error: error.message });
    } else {
      log("error", "request failed", { error: error.stack || String(error) });
      response = jsonResponse(500, { error: "Internal server error" });
    }
  }

  const keepAlive =
    request.keepAlive &&
    !request.hasBody &&
    !shuttingDown &&
    state.requests < MAX_REQUESTS_PER_CONNECTION;

  writeResponse(state, request, response, keepAlive);

  if (LOG_REQUESTS) {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    log("info", "request", {
      method: request.method,
      path: request.target,
      status: response.status,
      durationMs: Number(durationMs.toFixed(3)),
      connectionId: state.id,
    });
  }

  state.inFlight -= 1;
  activeRequests -= 1;

  // During shutdown, finish the in-flight request and then close. The process
  // exits naturally once the listener and all sockets are gone.
  if (shuttingDown && state.inFlight === 0) state.socket.end();
}

function onData(state, chunk) {
  if (state.closed) return;

  state.buffer = Buffer.concat([state.buffer, chunk]);

  while (!state.closed) {
    const headerEnd = state.buffer.indexOf("\r\n\r\n");

    if (headerEnd === -1) {
      if (state.buffer.length > MAX_HEADER_BYTES) {
        writeError(state, 431, "Request Header Fields Too Large");
      }
      return;
    }

    if (headerEnd > MAX_HEADER_BYTES) {
      writeError(state, 431, "Request Header Fields Too Large");
      return;
    }

    const head = state.buffer.subarray(0, headerEnd).toString("latin1");
    state.buffer = state.buffer.subarray(headerEnd + 4);

    let request;
    try {
      request = parseRequestHead(head);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 400;
      writeError(state, status, error.message || "Bad request");
      return;
    }

    state.requests += 1;

    // We do not read request bodies. Close after the response so an unread
    // body cannot be mistaken for the next request on a keep-alive connection.
    if (request.hasBody) request.keepAlive = false;

    state.inFlight += 1;
    activeRequests += 1;

    // Pipelined requests are parsed immediately. Chaining preserves response
    // order even when a handler awaits (for example /api/slow).
    state.chain = state.chain
      .then(() => handleRequest(state, request))
      .catch((error) => {
        log("error", "request chain failed", { error: error.stack || String(error) });
        state.socket.destroy();
      });

    // This connection is finished after the response. Do not interpret any
    // bytes that follow (for example an unread request body) as a new request.
    if (!request.keepAlive) return;
  }
}

function handleConnection(socket) {
  socket.setNoDelay(true);
  socket.setTimeout(KEEP_ALIVE_TIMEOUT_MS);

  const state = {
    id: nextConnectionId++,
    socket,
    buffer: Buffer.alloc(0),
    requests: 0,
    inFlight: 0,
    chain: Promise.resolve(),
    closed: false,
  };

  connections.add(state);

  socket.on("data", (chunk) => onData(state, chunk));
  socket.on("timeout", () => {
    if (state.inFlight === 0) socket.destroy();
  });
  socket.on("error", () => {
    // A client can disappear at any point. There is nothing useful to do.
  });
  socket.on("close", () => {
    state.closed = true;
    connections.delete(state);
  });
}

// ---------------------------------------------------------------------------
// Server lifecycle
// ---------------------------------------------------------------------------

const server = net.createServer(handleConnection);

server.on("error", (error) => {
  log("error", "server error", { error: error.message });
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  log("info", "listening", { host: HOST, port: PORT, runtime: "node" });
});

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;

  log("info", "shutdown started", {
    signal,
    connections: connections.size,
    activeRequests,
  });

  server.close(() => log("info", "listener closed"));

  for (const state of connections) {
    if (state.inFlight === 0) state.socket.destroy();
  }

  // Last resort: never hang forever because of a slow or malicious client.
  setTimeout(() => {
    for (const state of connections) state.socket.destroy();
    process.exit(0);
  }, SHUTDOWN_GRACE_MS).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
