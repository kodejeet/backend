"use strict";

// Capstone 02 — an HTTP/1.1 reverse proxy and load balancer.
//
// Standard library only. The interesting parts are not "forwarding a request";
// they are choosing an upstream, detecting failure, retrying safely, stripping
// hop-by-hop headers, enforcing deadlines, and draining on shutdown.

const http = require("node:http");
const net = require("node:net");
const { randomUUID } = require("node:crypto");

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 8080);
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 5000);
const MAX_RETRIES = Number(process.env.MAX_RETRIES || 2);
const HEALTH_INTERVAL_MS = Number(process.env.HEALTH_INTERVAL_MS || 2000);
const HEALTH_TIMEOUT_MS = Number(process.env.HEALTH_TIMEOUT_MS || 1000);
const CIRCUIT_FAILURE_THRESHOLD = Number(process.env.CIRCUIT_FAILURE_THRESHOLD || 3);
const CIRCUIT_COOLDOWN_MS = Number(process.env.CIRCUIT_COOLDOWN_MS || 5000);
const SHUTDOWN_GRACE_MS = Number(process.env.SHUTDOWN_GRACE_MS || 5000);
const LOG_REQUESTS = process.env.LOG_REQUESTS === "1";

const SERVER_NAME = "node-reverse-proxy/1.0";
const STARTED_AT = Date.now();

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const RETRYABLE_STATUS = new Set([502, 503, 504]);
const RETRYABLE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// ---------------------------------------------------------------------------
// Upstream pool
// ---------------------------------------------------------------------------

function parseUpstreams(raw) {
  if (!raw) throw new Error("UPSTREAMS is required, for example http://127.0.0.1:9001,http://127.0.0.1:9002");

  return raw.split(",").map((value, index) => {
    const url = new URL(value.trim());
    if (url.protocol !== "http:") {
      throw new Error(`upstream ${value} must use http:// (TLS belongs behind this proxy)`);
    }
    return {
      index,
      name: `${url.hostname}:${url.port || 80}`,
      url,
      healthy: true,
      failures: 0,
      openUntil: 0,
      lastError: null,
      requests: 0,
      successes: 0,
      failuresTotal: 0,
      retries: 0,
    };
  });
}

const upstreams = parseUpstreams(process.env.UPSTREAMS);
let nextIndex = 0;

function circuitOpen(upstream, now = Date.now()) {
  return upstream.openUntil > now;
}

function selectUpstream(excluded = new Set()) {
  const now = Date.now();
  for (let attempt = 0; attempt < upstreams.length; attempt += 1) {
    const upstream = upstreams[nextIndex];
    nextIndex = (nextIndex + 1) % upstreams.length;

    if (excluded.has(upstream)) continue;
    if (!upstream.healthy) continue;
    if (circuitOpen(upstream, now)) continue;

    // Half-open: reserve a probe window so a thundering herd does not all
    // rush to the recovering upstream at once.
    if (upstream.openUntil !== 0 && upstream.openUntil <= now) {
      upstream.openUntil = now + CIRCUIT_COOLDOWN_MS;
    }
    return upstream;
  }
  return null;
}

function recordSuccess(upstream) {
  upstream.failures = 0;
  upstream.openUntil = 0;
  upstream.healthy = true;
  upstream.successes += 1;
}

function recordFailure(upstream, error) {
  upstream.failures += 1;
  upstream.failuresTotal += 1;
  upstream.lastError = error instanceof Error ? error.message : String(error);

  if (upstream.failures >= CIRCUIT_FAILURE_THRESHOLD) {
    upstream.openUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
  }
}

// ---------------------------------------------------------------------------
// Health checks
// ---------------------------------------------------------------------------

function checkHealth(upstream) {
  const request = http.get(
    {
      hostname: upstream.url.hostname,
      port: upstream.url.port || 80,
      path: "/health",
      agent: false,
      timeout: HEALTH_TIMEOUT_MS,
    },
    (response) => {
      response.resume();
      if (response.statusCode >= 200 && response.statusCode < 300) {
        upstream.healthy = true;
        upstream.failures = 0;
        upstream.openUntil = 0;
      } else {
        upstream.healthy = false;
        upstream.lastError = `health ${response.statusCode}`;
      }
    },
  );

  request.on("timeout", () => request.destroy(new Error("health check timeout")));
  request.on("error", (error) => {
    upstream.healthy = false;
    upstream.lastError = error.message;
  });
}

let healthTimer = null;
if (HEALTH_INTERVAL_MS > 0) {
  healthTimer = setInterval(() => {
    for (const upstream of upstreams) checkHealth(upstream);
  }, HEALTH_INTERVAL_MS);
  healthTimer.unref();
}

// ---------------------------------------------------------------------------
// Header handling
// ---------------------------------------------------------------------------

function connectionTokens(headers) {
  const value = headers.connection;
  if (!value) return [];
  return String(value)
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
}

function filterHeaders(headers, extra = new Set()) {
  const remove = new Set(HOP_BY_HOP);
  for (const token of connectionTokens(headers)) remove.add(token);
  for (const token of extra) remove.add(token);

  const filtered = {};
  for (const [name, value] of Object.entries(headers)) {
    if (remove.has(name.toLowerCase())) continue;
    filtered[name] = value;
  }
  return filtered;
}

function buildRequestHeaders(request) {
  const headers = filterHeaders(request.headers);
  const forwardedFor = request.headers["x-forwarded-for"]
    ? `${request.headers["x-forwarded-for"]}, ${request.socket.remoteAddress}`
    : request.socket.remoteAddress;

  headers["x-forwarded-for"] = forwardedFor;
  headers["x-forwarded-proto"] = "http";
  headers["x-forwarded-host"] = request.headers.host || "";
  headers["x-request-id"] = request.headers["x-request-id"] || randomUUID();
  return headers;
}

function buildResponseHeaders(response, upstream) {
  const headers = filterHeaders(response.headers);
  headers.via = `1.1 ${SERVER_NAME}`;
  headers["x-proxy-upstream"] = upstream.name;
  return headers;
}

// ---------------------------------------------------------------------------
// Proxy path
// ---------------------------------------------------------------------------

const stats = {
  startedAt: new Date(STARTED_AT).toISOString(),
  requests: 0,
  proxied: 0,
  errors: 0,
  retries: 0,
};

const sockets = new Set();
let inFlight = 0;
let shuttingDown = false;

function respondError(response, status, message) {
  if (response.headersSent) return;
  const body = JSON.stringify({ error: message });
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    connection: shuttingDown ? "close" : "keep-alive",
  });
  response.end(body);
}

function hasRequestBody(request) {
  if (request.headers["transfer-encoding"]) return true;
  const length = Number(request.headers["content-length"]);
  return Number.isFinite(length) && length > 0;
}

function proxyAttempt(request, response, upstream, attempt, maxAttempts, onError) {
  const canRetry = RETRYABLE_METHODS.has(request.method);
  const headers = buildRequestHeaders(request);

  return new Promise((resolve) => {
    let settled = false;
    let timer = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    const upstreamRequest = http.request({
      hostname: upstream.url.hostname,
      port: upstream.url.port || 80,
      method: request.method,
      path: request.url,
      headers,
      agent,
    });

    upstreamRequest.on("response", (upstreamResponse) => {
      if (settled) {
        upstreamResponse.resume();
        return;
      }
      if (timer) clearTimeout(timer);
      upstream.requests += 1;

      const retryStatus =
        canRetry && RETRYABLE_STATUS.has(upstreamResponse.statusCode) && attempt < maxAttempts - 1;

      if (retryStatus) {
        upstream.retries += 1;
        recordFailure(upstream, `status ${upstreamResponse.statusCode}`);
        upstreamResponse.resume();
        upstreamRequest.destroy();
        finish({ result: "retry", error: new Error(`upstream status ${upstreamResponse.statusCode}`) });
        return;
      }

      if (upstreamResponse.statusCode >= 500) {
        recordFailure(upstream, `status ${upstreamResponse.statusCode}`);
      } else {
        recordSuccess(upstream);
      }

      stats.proxied += 1;
      const headersOut = buildResponseHeaders(upstreamResponse, upstream);
      if (shuttingDown) {
        headersOut.connection = "close";
        response.shouldKeepAlive = false;
      }

      response.writeHead(upstreamResponse.statusCode, headersOut);
      upstreamResponse.pipe(response);

      upstreamResponse.on("end", () => finish({ result: "done" }));
      upstreamResponse.on("error", (error) => {
        onError(error);
        if (!response.headersSent) {
          respondError(response, 502, "Upstream response failed");
        } else {
          response.destroy(error);
        }
        finish({ result: "done" });
      });
    });

    upstreamRequest.on("error", (error) => {
      if (settled) return;
      if (timer) clearTimeout(timer);
      recordFailure(upstream, error);

      if (canRetry && attempt < maxAttempts - 1 && !response.headersSent) {
        finish({ result: "retry", error });
      } else {
        onError(error);
        respondError(response, error.code === "ETIMEDOUT" ? 504 : 502, "Upstream request failed");
        finish({ result: "done" });
      }
    });

    timer = setTimeout(() => {
      upstreamRequest.destroy(Object.assign(new Error("upstream timeout"), { code: "ETIMEDOUT" }));
    }, UPSTREAM_TIMEOUT_MS);

    request.on("aborted", () => upstreamRequest.destroy());
    response.on("close", () => {
      if (!response.writableEnded) upstreamRequest.destroy();
    });

    if (hasRequestBody(request)) {
      request.pipe(upstreamRequest);
    } else {
      upstreamRequest.end();
    }
  });
}

async function proxyRequest(request, response) {
  const canRetry = RETRYABLE_METHODS.has(request.method);
  const maxAttempts = canRetry ? 1 + MAX_RETRIES : 1;
  const excluded = new Set();
  let lastError = null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const upstream = selectUpstream(excluded);
    if (!upstream) break;

    excluded.add(upstream);
    const outcome = await proxyAttempt(
      request,
      response,
      upstream,
      attempt,
      maxAttempts,
      (error) => {
        lastError = error;
      },
    );

    if (outcome.result === "done") return;
    lastError = outcome.error;
    stats.retries += 1;
  }

  if (!response.headersSent) {
    stats.errors += 1;
    if (excluded.size === 0) {
      respondError(response, 503, "No healthy upstream");
    } else if (lastError && lastError.code === "ETIMEDOUT") {
      respondError(response, 504, "Upstream timeout");
    } else {
      respondError(response, 502, "All upstream attempts failed");
    }
  }
}

// ---------------------------------------------------------------------------
// WebSocket / arbitrary upgrade passthrough
// ---------------------------------------------------------------------------

function handleUpgrade(request, clientSocket, head) {
  const upstream = selectUpstream();
  if (!upstream) {
    clientSocket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
    return;
  }

  const target = net.connect({
    hostname: upstream.url.hostname,
    port: upstream.url.port || 80,
  });

  target.on("connect", () => {
    upstream.requests += 1;
    const forwardedFor = request.headers["x-forwarded-for"]
      ? `${request.headers["x-forwarded-for"]}, ${request.socket.remoteAddress}`
      : request.socket.remoteAddress;

    const lines = [`${request.method} ${request.url} HTTP/1.1`];
    for (let index = 0; index < request.rawHeaders.length; index += 2) {
      lines.push(`${request.rawHeaders[index]}: ${request.rawHeaders[index + 1]}`);
    }
    lines.push(
      `X-Forwarded-For: ${forwardedFor}`,
      "X-Forwarded-Proto: http",
      `X-Forwarded-Host: ${request.headers.host || ""}`,
    );

    target.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head && head.length > 0) target.write(head);

    clientSocket.pipe(target);
    target.pipe(clientSocket);

    target.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => target.destroy());
    target.on("close", () => clientSocket.destroy());
    clientSocket.on("close", () => target.destroy());
  });

  target.on("error", (error) => {
    recordFailure(upstream, error);
    clientSocket.destroy();
  });
}

// ---------------------------------------------------------------------------
// Internal endpoints
// ---------------------------------------------------------------------------

function upstreamSnapshot(upstream) {
  return {
    name: upstream.name,
    healthy: upstream.healthy,
    circuitOpen: circuitOpen(upstream),
    failures: upstream.failures,
    requests: upstream.requests,
    successes: upstream.successes,
    failuresTotal: upstream.failuresTotal,
    retries: upstream.retries,
    lastError: upstream.lastError,
  };
}

function handleInternal(request, response) {
  const pathname = new URL(request.url, "http://proxy").pathname;

  if (pathname === "/__proxy/health") {
    const body = JSON.stringify({
      ok: true,
      runtime: "node",
      uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
    });
    response.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(body),
      "cache-control": "no-store",
    });
    response.end(body);
    return;
  }

  if (pathname === "/__proxy/stats") {
    const body = JSON.stringify({
      ...stats,
      uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
      inFlight,
      upstreams: upstreams.map(upstreamSnapshot),
    });
    response.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(body),
      "cache-control": "no-store",
    });
    response.end(body);
    return;
  }

  if (pathname === "/__proxy/upstreams") {
    const body = JSON.stringify({ upstreams: upstreams.map(upstreamSnapshot) });
    response.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(body),
      "cache-control": "no-store",
    });
    response.end(body);
    return;
  }

  respondError(response, 404, "Not found");
}

// ---------------------------------------------------------------------------
// Server lifecycle
// ---------------------------------------------------------------------------

const agent = new http.Agent({
  keepAlive: true,
  maxSockets: 512,
  maxFreeSockets: 256,
});

const server = http.createServer((request, response) => {
  if (request.url.startsWith("/__proxy/")) {
    handleInternal(request, response);
    return;
  }

  stats.requests += 1;
  inFlight += 1;
  const startedAt = process.hrtime.bigint();

  proxyRequest(request, response)
    .catch((error) => {
      stats.errors += 1;
      log("error", "proxy request failed", { error: error.stack || String(error) });
      respondError(response, 502, "Proxy error");
    })
    .finally(() => {
      inFlight -= 1;
      if (LOG_REQUESTS) {
        log("info", "request", {
          method: request.method,
          path: request.url,
          status: response.statusCode,
          durationMs: Number(process.hrtime.bigint() - startedAt) / 1e6,
          inFlight,
        });
      }
    });
});

server.on("connection", (socket) => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
});

server.on("upgrade", handleUpgrade);

server.on("error", (error) => {
  log("error", "server error", { error: error.message });
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  log("info", "listening", {
    host: HOST,
    port: PORT,
    runtime: "node",
    upstreams: upstreams.map((upstream) => upstream.name),
  });
});

function log(level, message, fields = {}) {
  process.stdout.write(
    `${JSON.stringify({ time: new Date().toISOString(), level, message, ...fields })}\n`,
  );
}

let shutdownTimer = null;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (healthTimer) clearInterval(healthTimer);

  log("info", "shutdown started", {
    signal,
    connections: sockets.size,
    inFlight,
  });

  server.close(() => {
    if (shutdownTimer) clearTimeout(shutdownTimer);
    agent.destroy();
    log("info", "shutdown complete");
    process.exit(0);
  });

  server.closeIdleConnections?.();

  shutdownTimer = setTimeout(() => {
    server.closeAllConnections?.();
    for (const socket of sockets) socket.destroy();
    agent.destroy();
    process.exit(0);
  }, SHUTDOWN_GRACE_MS);
  shutdownTimer.unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
