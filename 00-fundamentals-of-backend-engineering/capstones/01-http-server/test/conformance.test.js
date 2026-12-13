"use strict";

// Raw-socket conformance tests for both HTTP servers.
//
// We deliberately do not use fetch for the protocol tests: fetch hides
// keep-alive, pipelining, and malformed-request behavior. Each target gets the
// same suite so Node and Go are held to the same contract.

const { describe, test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const path = require("node:path");
const fs = require("node:fs");

const ROOT = path.resolve(__dirname, "..");
const NODE_DIR = path.join(ROOT, "node");
const GO_DIR = path.join(ROOT, "go");
const GO_BIN = path.join(GO_DIR, "bin", "http-server");

const targets = [
  {
    name: "node",
    command: process.execPath,
    args: [path.join(NODE_DIR, "server.js")],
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

async function waitForHealth(port, child, logs) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`server exited early (${child.exitCode})\n${logs()}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(250),
      });
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await delay(50);
  }
  throw new Error(`server did not become healthy\n${logs()}`);
}

async function startServer(target) {
  const port = await freePort();
  const child = spawn(target.command, target.args, {
    cwd: target.cwd,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      SHUTDOWN_GRACE_MS: "3000",
      LOG_REQUESTS: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });

  await waitForHealth(port, child, () => output);
  return { child, port, logs: () => output };
}

async function stopServer(server) {
  if (!server || server.child.exitCode !== null) return;
  server.child.kill("SIGTERM");
  await Promise.race([
    once(server.child, "exit"),
    delay(4000).then(() => server.child.kill("SIGKILL")),
  ]);
}

function parseResponse(buffer, { head = false } = {}) {
  const headerEnd = buffer.indexOf("\r\n\r\n");
  if (headerEnd === -1) return null;

  const lines = buffer.subarray(0, headerEnd).toString("latin1").split("\r\n");
  const statusLine = lines.shift();
  const match = /^HTTP\/1\.[01] (\d{3}) (.*)$/.exec(statusLine);
  if (!match) throw new Error(`invalid status line: ${statusLine}`);

  const headers = Object.create(null);
  for (const line of lines) {
    const separator = line.indexOf(":");
    if (separator <= 0) throw new Error(`invalid response header: ${line}`);
    headers[line.slice(0, separator).trim().toLowerCase()] = line.slice(separator + 1).trim();
  }

  const declaredLength = Number(headers["content-length"] || 0);
  const framedLength = head || match[1] === "304" ? 0 : declaredLength;
  const total = headerEnd + 4 + framedLength;
  if (buffer.length < total) return null;

  return {
    status: Number(match[1]),
    headers,
    body: buffer.subarray(headerEnd + 4, total),
    rest: buffer.subarray(total),
    declaredLength,
  };
}

async function connect(port) {
  const socket = net.connect({ host: "127.0.0.1", port });
  const state = {
    buffer: Buffer.alloc(0),
    waiters: [],
    closed: false,
  };

  socket.on("data", (chunk) => {
    state.buffer = Buffer.concat([state.buffer, chunk]);
    pump(state);
  });
  socket.on("error", (error) => {
    state.closed = true;
    rejectAll(state, error);
  });
  socket.on("close", () => {
    state.closed = true;
    rejectAll(state, new Error("socket closed before a complete response"));
  });

  await once(socket, "connect");

  return {
    socket,
    send(text) {
      socket.write(text);
    },
    read(options = {}) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("response timeout")), 3000);
        state.waiters.push({
          options,
          resolve(value) {
            clearTimeout(timer);
            resolve(value);
          },
          reject(error) {
            clearTimeout(timer);
            reject(error);
          },
        });
        pump(state);
      });
    },
    end() {
      socket.end();
    },
    destroy() {
      socket.destroy();
    },
  };
}

function pump(state) {
  while (state.waiters.length > 0) {
    const waiter = state.waiters[0];
    const parsed = parseResponse(state.buffer, waiter.options);
    if (!parsed) return;
    state.buffer = parsed.rest;
    state.waiters.shift();
    waiter.resolve(parsed);
  }
}

function rejectAll(state, error) {
  for (const waiter of state.waiters.splice(0)) waiter.reject(error);
}

function requestText(target, { method = "GET", headers = {}, version = "HTTP/1.1" } = {}) {
  const lines = [`${method} ${target} ${version}`, "Host: 127.0.0.1"];
  for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
  return `${lines.join("\r\n")}\r\n\r\n`;
}

function bodyText(response) {
  return response.body.toString("utf8");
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
      reject(new Error("server accepted a new connection during shutdown"));
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      socket.destroy();
      if (error.code === "ECONNREFUSED") resolve();
      else reject(error);
    });
  });
}

for (const target of targets) {
  describe(`${target.name}: HTTP conformance`, () => {
    let server;

    before(async () => {
      server = await startServer(target);
    });

    after(async () => {
      await stopServer(server);
    });

    test("GET /health returns JSON and a keep-alive connection", async () => {
      const client = await connect(server.port);
      try {
        client.send(requestText("/health"));
        const response = await client.read();
        assert.equal(response.status, 200);
        assert.match(response.headers["content-type"], /application\/json/);
        assert.equal(response.headers.connection, "keep-alive");
        assert.ok(response.headers.etag);
        assert.equal(Number(response.headers["content-length"]), response.body.length);

        const body = JSON.parse(bodyText(response));
        assert.equal(body.ok, true);
        assert.equal(typeof body.uptimeSeconds, "number");
      } finally {
        client.destroy();
      }
    });

    test("GET /api/books paginates and validates query parameters", async () => {
      const client = await connect(server.port);
      try {
        client.send(requestText("/api/books?limit=2&offset=1"));
        const response = await client.read();
        assert.equal(response.status, 200);

        const body = JSON.parse(bodyText(response));
        assert.equal(body.data.length, 2);
        assert.equal(body.data[0].id, 2);
        assert.deepEqual(body.pagination, { total: 5, limit: 2, offset: 1 });

        client.send(requestText("/api/books?limit=0"));
        const invalid = await client.read();
        assert.equal(invalid.status, 400);
      } finally {
        client.destroy();
      }
    });

    test("GET /api/books/:id returns one book and 404 for a missing id", async () => {
      const client = await connect(server.port);
      try {
        client.send(requestText("/api/books/3"));
        const found = await client.read();
        assert.equal(found.status, 200);
        assert.equal(JSON.parse(bodyText(found)).data.title, "Designing Data-Intensive Applications");

        client.send(requestText("/api/books/999"));
        const missing = await client.read();
        assert.equal(missing.status, 404);
      } finally {
        client.destroy();
      }
    });

    test("unknown routes return 404 and unsupported methods return 405", async () => {
      const client = await connect(server.port);
      try {
        client.send(requestText("/nope"));
        const notFound = await client.read();
        assert.equal(notFound.status, 404);

        client.send(requestText("/api/books", { method: "POST" }));
        const notAllowed = await client.read();
        assert.equal(notAllowed.status, 405);
        assert.equal(notAllowed.headers.allow, "GET, HEAD");
      } finally {
        client.destroy();
      }
    });

    test("HEAD sends headers but no body", async () => {
      const client = await connect(server.port);
      try {
        client.send(requestText("/health", { method: "HEAD" }));
        const response = await client.read({ head: true });
        assert.equal(response.status, 200);
        assert.equal(response.body.length, 0);
        assert.ok(Number(response.headers["content-length"]) > 0);
      } finally {
        client.destroy();
      }
    });

    test("ETag produces a 304 with an empty body", async (t) => {
      const client = await connect(server.port);
      try {
        client.send(requestText("/api/books/1"));
        const first = await client.read();
        assert.equal(first.status, 200);
        const etag = first.headers.etag;
        assert.ok(etag);

        client.send(requestText("/api/books/1", { method: "HEAD" }));
        const head = await client.read({ head: true });
        assert.equal(head.status, 200);
        assert.equal(head.declaredLength, first.body.length);
        assert.equal(head.body.length, 0);

        client.send(requestText("/api/books/1", { headers: { "If-None-Match": etag } }));
        const cached = await client.read();
        assert.equal(cached.status, 304);
        assert.equal(cached.headers.etag, etag);
        assert.equal(cached.body.length, 0);
        if (cached.headers["content-length"] !== undefined) {
          assert.equal(cached.declaredLength, first.body.length);
        }
        for (const [label, response] of [["GET", first], ["HEAD", head], ["conditional GET", cached]]) {
          const length = response.headers["content-length"] ?? "absent";
          t.diagnostic(`${label} -> ${response.status}, length ${length}, body ${response.body.length} bytes`);
        }
        // Stray bytes from a 304 would corrupt the next status line.
        client.send(requestText("/api/books/1"));
        const next = await client.read();
        assert.equal(next.status, 200);
        assert.deepEqual(next.body, first.body);
      } finally {
        client.destroy();
      }
    });

    test("keep-alive handles sequential requests on one socket", async () => {
      const client = await connect(server.port);
      try {
        client.send(requestText("/health"));
        const first = await client.read();
        assert.equal(first.status, 200);

        client.send(requestText("/api/books/2"));
        const second = await client.read();
        assert.equal(second.status, 200);
        assert.equal(JSON.parse(bodyText(second)).data.id, 2);
        assert.equal(second.headers.connection, "keep-alive");
      } finally {
        client.destroy();
      }
    });

    test("pipelined requests are answered in order", async () => {
      const client = await connect(server.port);
      try {
        client.send(requestText("/health") + requestText("/api/books/4"));
        const first = await client.read();
        const second = await client.read();
        assert.equal(first.status, 200);
        assert.equal(JSON.parse(bodyText(first)).ok, true);
        assert.equal(second.status, 200);
        assert.equal(JSON.parse(bodyText(second)).data.id, 4);
      } finally {
        client.destroy();
      }
    });

    test("Connection: close is honoured", async () => {
      const client = await connect(server.port);
      try {
        const closed = once(client.socket, "close");
        client.send(requestText("/health", { headers: { Connection: "close" } }));
        const response = await client.read();
        assert.equal(response.status, 200);
        assert.equal(response.headers.connection, "close");
        await closed;
      } finally {
        client.destroy();
      }
    });

    test("malformed requests return 400", async () => {
      const client = await connect(server.port);
      try {
        client.send("BOGUS\r\n\r\n");
        const response = await client.read();
        assert.equal(response.status, 400);
      } finally {
        client.destroy();
      }
    });

    test("oversized headers return 431", async () => {
      const client = await connect(server.port);
      try {
        client.send(
          `GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Big: ${"a".repeat(20_000)}\r\n\r\n`,
        );
        const response = await client.read();
        assert.equal(response.status, 431);
      } finally {
        client.destroy();
      }
    });

    test("SIGTERM drains an in-flight request and refuses new connections", async () => {
      const shutdownServer = await startServer(target);
      const client = await connect(shutdownServer.port);

      try {
        client.send(requestText("/api/slow?ms=600"));
        await delay(100);
        shutdownServer.child.kill("SIGTERM");

        const response = await client.read();
        assert.equal(response.status, 200);
        assert.equal(JSON.parse(bodyText(response)).sleptMs, 600);
        assert.equal(response.headers.connection, "close");

        await Promise.race([
          once(shutdownServer.child, "exit"),
          delay(3000).then(() => {
            throw new Error("server did not exit after SIGTERM");
          }),
        ]);

        await expectConnectionRefused(shutdownServer.port);
      } finally {
        client.destroy();
        await stopServer(shutdownServer);
      }
    });
  });
}
