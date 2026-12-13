"use strict";

// Conformance tests for both reverse-proxy implementations.
//
// The upstreams are real HTTP servers in this process. The proxy under test is
// a child process, because the tests need to send SIGTERM and inspect exit
// behaviour. Both targets run the same suite.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");

const ROOT = path.resolve(__dirname, "..");
const NODE_DIR = path.join(ROOT, "node");
const GO_DIR = path.join(ROOT, "go");
const GO_BIN = path.join(GO_DIR, "bin", "reverse-proxy");

const targets = [
  {
    name: "node",
    command: process.execPath,
    args: [path.join(NODE_DIR, "proxy.js")],
    cwd: NODE_DIR,
  },
  {
    name: "go",
    command: GO_BIN,
    args: [],
    cwd: GO_DIR,
  },
].filter(target => (process.env.TARGETS || "node,go").split(",").includes(target.name));

if (!targets.length) throw new Error("Choose TARGETS=node or TARGETS=go.");
if (targets.some(target => target.name === "go") && !fs.existsSync(GO_BIN)) {
  throw new Error("Go binary missing. Run npm test to build it, or npm run test:node.");
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function request(port, requestPath, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const requestHeaders = { ...headers };
    if (body !== undefined) requestHeaders["content-length"] = String(Buffer.byteLength(body));

    const clientRequest = http.request(
      { host: "127.0.0.1", port, path: requestPath, method, headers: requestHeaders },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );

    clientRequest.on("error", reject);
    if (body !== undefined) clientRequest.write(body);
    clientRequest.end();
  });
}

async function startUpstream(options) {
  const state = {
    name: options.name,
    failRequests: 0,
    failHealth: Boolean(options.failHealth),
    failPath: options.failPath || null,
  };

  const server = http.createServer((incoming, response) => {
    const url = new URL(incoming.url, "http://upstream");

    if (url.pathname === "/health") {
      response.writeHead(state.failHealth ? 500 : 200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: !state.failHealth, name: state.name }));
      return;
    }

    if (url.pathname === "/echo") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ name: state.name, headers: incoming.headers, url: incoming.url }));
      return;
    }

    if (url.pathname === "/headers") {
      response.writeHead(200, {
        "content-type": "application/json",
        "x-upstream": state.name,
        connection: "X-Hop",
        "x-hop": "secret",
      });
      response.end(JSON.stringify({ ok: true, name: state.name }));
      return;
    }

    if (url.pathname === "/fail") {
      state.failRequests += 1;
      const fails = state.failPath && url.pathname.startsWith(state.failPath);
      response.writeHead(fails ? 502 : 200, { "content-type": "application/json" });
      response.end(JSON.stringify({ name: state.name, failed: Boolean(fails) }));
      return;
    }

    if (url.pathname === "/slow") {
      const ms = Number(url.searchParams.get("ms") || 100);
      setTimeout(() => {
        if (response.writableEnded || response.destroyed) return;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ name: state.name, slow: ms }));
      }, ms);
      return;
    }

    if (url.pathname === "/body") {
      const chunks = [];
      incoming.on("data", (chunk) => chunks.push(chunk));
      incoming.on("end", () => {
        response.writeHead(200, { "content-type": "text/plain" });
        response.end(Buffer.concat(chunks));
      });
      return;
    }

    if (url.pathname === "/status") {
      const code = Number(url.searchParams.get("code") || 200);
      response.writeHead(code, { "content-type": "application/json" });
      response.end(JSON.stringify({ name: state.name, code }));
      return;
    }

    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
  });

  server.on("upgrade", (incoming, socket) => {
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
    );
    socket.on("data", (chunk) => socket.write(chunk));
  });

  // Track sockets ourselves: upgraded (WebSocket) connections are not closed
  // by server.closeAllConnections(), so the test would hang in cleanup.
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  // Keep the mutable state object itself (not a copy) so tests can flip
  // failHealth at runtime and have the request handler observe it.
  state.server = server;
  state.port = server.address().port;
  state.sockets = sockets;
  return state;
}

async function closeServer(server, sockets) {
  for (const socket of sockets) socket.destroy();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}

async function startProxy(target, upstreams, env = {}) {
  const port = await freePort();
  const child = spawn(target.command, target.args, {
    cwd: target.cwd,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      UPSTREAMS: upstreams.map((upstream) => `http://127.0.0.1:${upstream.port}`).join(","),
      HEALTH_INTERVAL_MS: "0",
      HEALTH_TIMEOUT_MS: "500",
      UPSTREAM_TIMEOUT_MS: "1000",
      MAX_RETRIES: "2",
      CIRCUIT_FAILURE_THRESHOLD: "3",
      CIRCUIT_COOLDOWN_MS: "1000",
      SHUTDOWN_GRACE_MS: "3000",
      LOG_REQUESTS: "0",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let logs = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    logs += chunk;
  });
  child.stderr.on("data", (chunk) => {
    logs += chunk;
  });

  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`proxy exited early (${child.exitCode})\n${logs}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/__proxy/health`, {
        signal: AbortSignal.timeout(250),
      });
      if (response.ok) return { child, port, logs: () => logs };
    } catch {
      // Not listening yet.
    }
    await delay(50);
  }

  throw new Error(`proxy did not become healthy\n${logs}`);
}

async function stopProxy(proxy) {
  if (!proxy || proxy.child.exitCode !== null) return;
  proxy.child.kill("SIGTERM");
  await Promise.race([
    once(proxy.child, "exit"),
    delay(4000).then(() => {
      proxy.child.kill("SIGKILL");
    }),
  ]);
}

async function withProxy(target, upstreamOptions, env, fn) {
  const upstreams = await Promise.all(upstreamOptions.map(startUpstream));
  const proxy = await startProxy(target, upstreams, env);
  try {
    return await fn({ proxy, upstreams });
  } finally {
    await stopProxy(proxy);
    await Promise.all(upstreams.map((upstream) => closeServer(upstream.server, upstream.sockets)));
  }
}

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(50);
  }
  throw new Error("condition was not met before the deadline");
}

async function expectConnectionRefused(port) {
  await new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("connection attempt did not fail"));
    }, 1000);

    socket.once("connect", () => {
      clearTimeout(timer);
      socket.destroy();
      reject(new Error("proxy accepted a new connection during shutdown"));
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      socket.destroy();
      if (error.code === "ECONNREFUSED") resolve();
      else reject(error);
    });
  });
}

async function websocketEcho(port, requestPath) {
  const socket = net.connect({ host: "127.0.0.1", port });
  await once(socket, "connect");

  socket.write(
    `GET ${requestPath} HTTP/1.1\r\n` +
      `Host: 127.0.0.1:${port}\r\n` +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
      "Sec-WebSocket-Version: 13\r\n\r\n",
  );

  const result = await new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    let upgraded = false;
    let statusLine = "";
    let sentHello = false;

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("WebSocket upgrade timed out"));
    }, 3000);

    const succeedIfEchoed = () => {
      if (!upgraded || buffer.length === 0) return;
      clearTimeout(timer);
      const echo = buffer.toString("utf8");
      socket.destroy();
      resolve({ statusLine, echo });
    };

    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);

      // The 101 response and the first echoed bytes can share a TCP segment,
      // so parse the headers once, keep the remainder, and check for an echo.
      if (!upgraded && buffer.includes("\r\n\r\n")) {
        const headerEnd = buffer.indexOf("\r\n\r\n");
        statusLine = buffer.subarray(0, headerEnd).toString("latin1").split("\r\n")[0];
        buffer = buffer.subarray(headerEnd + 4);
        upgraded = true;
        if (!sentHello) {
          sentHello = true;
          socket.write("hello");
        }
      }

      succeedIfEchoed();
    });

    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

  return result;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

for (const target of targets) {
  describe(`${target.name}: reverse proxy conformance`, () => {
    test("round robin distributes requests across healthy upstreams", async () => {
      await withProxy(target, [{ name: "a" }, { name: "b" }, { name: "c" }], {}, async ({ proxy }) => {
        const names = [];
        for (let index = 0; index < 6; index += 1) {
          const response = await request(proxy.port, "/echo");
          assert.equal(response.status, 200);
          names.push(JSON.parse(response.body).name);
        }
        assert.deepEqual(names, ["a", "b", "c", "a", "b", "c"]);
      });
    });

    test("retries a 502 on another upstream", async () => {
      await withProxy(
        target,
        [{ name: "a", failPath: "/fail" }, { name: "b" }],
        { MAX_RETRIES: "2" },
        async ({ proxy, upstreams }) => {
          const response = await request(proxy.port, "/fail");
          assert.equal(response.status, 200);
          assert.equal(response.headers["x-proxy-upstream"], `127.0.0.1:${upstreams[1].port}`);

          const stats = JSON.parse((await request(proxy.port, "/__proxy/stats")).body);
          assert.ok(stats.retries >= 1);
        },
      );
    });

    test("a POST reaching a 502 origin is never replayed", async () => {
      await withProxy(
        target,
        [{ name: "a", failPath: "/fail" }, { name: "b" }],
        { MAX_RETRIES: "2" },
        async ({ proxy, upstreams }) => {
          const response = await request(proxy.port, "/fail", { method: "POST", body: "order=42" });
          assert.equal(response.status, 502);
          // The final status alone cannot tell me how many origins saw the write.
          assert.deepEqual(upstreams.map(origin => origin.failRequests), [1, 0]);
        },
      );
    });

    test("returns 504 when the upstream deadline is exceeded", async () => {
      await withProxy(
        target,
        [{ name: "a" }, { name: "b" }],
        { UPSTREAM_TIMEOUT_MS: "100", MAX_RETRIES: "2" },
        async ({ proxy }) => {
          const startedAt = Date.now();
          const response = await request(proxy.port, "/slow?ms=500");
          assert.equal(response.status, 504);
          assert.ok(Date.now() - startedAt < 1500);
        },
      );
    });

    test("returns 503 when no upstream is healthy, then recovers", async () => {
      await withProxy(
        target,
        [{ name: "a", failHealth: true }],
        { HEALTH_INTERVAL_MS: "100", HEALTH_TIMEOUT_MS: "200" },
        async ({ proxy, upstreams }) => {
          await waitFor(async () => {
            const stats = JSON.parse((await request(proxy.port, "/__proxy/stats")).body);
            return stats.upstreams.every((upstream) => !upstream.healthy);
          });

          const unavailable = await request(proxy.port, "/echo");
          assert.equal(unavailable.status, 503);

          upstreams[0].failHealth = false;
          await waitFor(async () => {
            const stats = JSON.parse((await request(proxy.port, "/__proxy/stats")).body);
            return stats.upstreams.every((upstream) => upstream.healthy);
          });

          const recovered = await request(proxy.port, "/echo");
          assert.equal(recovered.status, 200);
        },
      );
    });

    test("strips hop-by-hop request headers and adds forwarding headers", async () => {
      await withProxy(target, [{ name: "a" }], {}, async ({ proxy }) => {
        const response = await request(proxy.port, "/echo", {
          headers: {
            "x-custom": "keep",
            connection: "keep-alive, X-Remove-Me",
            "x-remove-me": "secret",
            "proxy-authorization": "secret",
          },
        });

        assert.equal(response.status, 200);
        const echoed = JSON.parse(response.body).headers;
        assert.equal(echoed["x-custom"], "keep");
        assert.equal(echoed["x-remove-me"], undefined);
        assert.equal(echoed["proxy-authorization"], undefined);
        assert.match(echoed["x-forwarded-for"], /127\.0\.0\.1/);
        assert.equal(echoed["x-forwarded-proto"], "http");
        assert.ok(echoed["x-request-id"]);
      });
    });

    test("strips hop-by-hop response headers and adds proxy headers", async () => {
      await withProxy(target, [{ name: "a" }], {}, async ({ proxy }) => {
        const response = await request(proxy.port, "/headers");
        assert.equal(response.status, 200);
        assert.equal(response.headers["x-hop"], undefined);
        assert.equal(response.headers["x-upstream"], "a");
        assert.ok(response.headers.via);
        assert.ok(response.headers["x-proxy-upstream"]);
      });
    });

    test("streams a request body to the upstream", async () => {
      await withProxy(target, [{ name: "a" }], {}, async ({ proxy }) => {
        const body = "hello from the client";
        const response = await request(proxy.port, "/body", { method: "POST", body });
        assert.equal(response.status, 200);
        assert.equal(response.body, body);
      });
    });

    test("passes through non-2xx responses", async () => {
      await withProxy(target, [{ name: "a" }], {}, async ({ proxy }) => {
        const response = await request(proxy.port, "/status?code=418");
        assert.equal(response.status, 418);
        assert.equal(JSON.parse(response.body).code, 418);
      });
    });

    test("proxies a WebSocket upgrade and pipes bytes", async () => {
      // A tunnel cannot be "drained" like a request, so keep the shutdown
      // grace short for this test.
      await withProxy(target, [{ name: "a" }], { SHUTDOWN_GRACE_MS: "300" }, async ({ proxy }) => {
        const result = await websocketEcho(proxy.port, "/ws");
        assert.match(result.statusLine, /101/);
        assert.equal(result.echo, "hello");
      });
    });

    test("SIGTERM drains an in-flight request and refuses new connections", async () => {
      const upstreams = await Promise.all([{ name: "a" }].map(startUpstream));
      const proxy = await startProxy(target, upstreams, { UPSTREAM_TIMEOUT_MS: "2000" });

      try {
        const inFlight = request(proxy.port, "/slow?ms=500");
        await delay(100);
        proxy.child.kill("SIGTERM");

        const response = await inFlight;
        assert.equal(response.status, 200);
        assert.equal(response.headers.connection, "close");

        await Promise.race([
          once(proxy.child, "exit"),
          delay(4000).then(() => {
            throw new Error("proxy did not exit after SIGTERM");
          }),
        ]);

        await expectConnectionRefused(proxy.port);
      } finally {
        await stopProxy(proxy);
        await Promise.all(upstreams.map((upstream) => closeServer(upstream.server, upstream.sockets)));
      }
    });
  });
}
