"use strict";

// Each test starts its own process. I wait for an observation before sending
// a signal, rather than guessing how long this computer takes to start Node.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn, execFile } = require("node:child_process");
const { once } = require("node:events");
const { mkdtemp, copyFile, readFile, rm } = require("node:fs/promises");
const https = require("node:https");
const net = require("node:net");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const run = require("node:util").promisify(execFile);
const cwd = resolve(__dirname, "..");
const host = "127.0.0.1";

async function freePort() {
  const socket = net.createServer().listen(0, host);
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

async function start(t, script, env = {}) {
  let port = await freePort();
  while (port === env.HTTPS_PORT) port = await freePort();
  const url = `http://${host}:${port}`;
  const child = spawn(process.execPath, [script], {
    cwd, env: { ...process.env, HOST: host, PORT: port, HTTP_PORT: port, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(child, "close");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
  });
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => log += chunk);
  async function seen(line) {
    for (let i = 0; i < 500; i++) {
      if (log.includes(line)) return;
      if (child.exitCode !== null || child.signalCode !== null) break;
      await wait(10);
    }
    assert.fail(`${script} never printed "${line}"\n${log}`);
  }
  await seen(url);
  const request = (path, init) => fetch(url + path, { signal: AbortSignal.timeout(5000), ...init });
  return { request, child, closed, seen, url };
}

function json(body, method = "POST") {
  return { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } };
}

test("01 | my greeting counts UTF-8 bytes", async t => {
  const { request } = await start(t, "01-request-journey/raw-tcp-server.js");
  const response = await request("/hello?name=caf%C3%A9");
  const text = await response.text();
  assert.match(text, /^Hello, café\./);
  assert.equal(Number(response.headers.get("content-length")), Buffer.byteLength(text));
  assert.ok(text.length < Buffer.byteLength(text));
});

test("02 | I can follow Location, edit the book, then delete it", async t => {
  const { request } = await start(t, "02-http-routing/server.js");
  const created = await request("/api/books", json({ title: "Sockets", author: "Kode" }));
  assert.equal(created.status, 201);
  const path = created.headers.get("location");
  assert.equal(path, `/api/books/${(await created.json()).data.id}`);
  assert.equal((await request(path, json({ year: 2025 }, "PATCH"))).status, 200);
  assert.equal((await (await request(path)).json()).data.year, 2025);
  assert.equal((await request(path, { method: "DELETE" })).status, 200);
  assert.equal((await request(path)).status, 404);
});

test("02 | unknown path, wrong verb, media type and invalid page", async t => {
  const { request } = await start(t, "02-http-routing/server.js");
  assert.equal((await request("/missing")).status, 404);
  const wrong = await request("/api/books", { method: "PUT" });
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get("allow"), "GET, POST");
  assert.equal((await request("/api/books/1", { method: "PATCH", body: "{}" })).status, 415);
  assert.equal((await request("/api/books?limit=oops")).status, 400);
});

for (const [lab, path, limit] of [
  ["02-http-routing", "/api/books", 64],
  ["04-jwt-auth", "/api/login", 16],
  ["09-owasp", "/api/login", 16],
]) {
  test(`${lab} | JSON objects only, and I receive a 413 before close`, async t => {
    const { request } = await start(t, lab + "/server.js");
    for (const body of [null, []]) assert.equal((await request(path, json(body))).status, 400);
    const large = await request(path, json({ text: "x".repeat(limit * 1024) }));
    assert.equal(large.status, 413);
    assert.equal(large.headers.get("connection"), "close");
    assert.ok((await large.json()).error);
  });
}

test("03 | the redirect points at my trusted local TLS listener", async t => {
  const dir = await mkdtemp(join(tmpdir(), "tls-lab-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, "generate-cert.sh");
  await copyFile(join(cwd, "03-https-tls/generate-cert.sh"), script);
  await run("bash", [script]);
  const HTTPS_PORT = await freePort();
  const CERT_DIR = join(dir, "certs");
  const { request, seen } = await start(t, "03-https-tls/server.js", { HTTPS_PORT, CERT_DIR });
  const target = `https://${host}:${HTTPS_PORT}`;
  await seen(target);
  const response = await request("/api/tls", { redirect: "manual" });
  assert.equal(response.status, 301);
  assert.equal(response.headers.get("location"), target + "/api/tls");
  const ca = await readFile(join(CERT_DIR, "cert.pem"));
  const [secure] = await once(https.get(target + "/api/tls", { ca, agent: false }), "response");
  assert.equal(secure.statusCode, 200);
  let data = "";
  for await (const chunk of secure) data += chunk;
  assert.match(JSON.parse(data).tls.protocol, /^TLSv1\.[23]$/);
});

test("04 | anonymous, signed in, and allowed to administer are distinct", async t => {
  const { request } = await start(t, "04-jwt-auth/server.js", { TOKEN_TTL_SECONDS: 120 });
  assert.equal((await request("/api/me")).status, 401);
  const login = await request("/api/login", json({ username: "demo", password: "demo-password" }));
  assert.equal(login.status, 200);
  const headers = { Authorization: "Bearer " + (await login.json()).token };
  assert.equal((await request("/api/me", { headers })).status, 200);
  assert.equal((await request("/api/admin", { headers })).status, 403);
});

test("05 | three execution models, same answer, no assumed CPU speed", async () => {
  for (const name of ["blocking", "worker", "child-process"]) {
    const { stdout } = await run(process.execPath, [`05-threads/${name}.js`], {
      cwd, env: { ...process.env, FIB_N: "20" }, timeout: 5000,
    });
    assert.match(stdout, /fib\(20\) = 6765/);
    if (name === "blocking") assert.match(stdout, /A 100ms timer ran after \d+ms/);
  }
});

test("06 | I get a text echo after the WebSocket upgrade", async t => {
  const { url } = await start(t, "06-websocket/server.js");
  const ws = new WebSocket(url.replace("http:", "ws:"));
  t.after(() => ws.close());
  await new Promise((resolve, reject) => {
    ws.onopen = () => ws.send("café");
    ws.onerror = reject;
    ws.onmessage = event => { if (event.data === "echo: café") resolve(); };
  });
});

test("07 | three live TCP connections share one destination", async () => {
  const { stdout } = await run(process.execPath, ["07-tcp-ports/port-demo.js"], {
    cwd, env: { ...process.env, CONNECTIONS: "3" }, timeout: 5000,
  });
  const rows = [...stdout.matchAll(/127\.0\.0\.1:(\d+) -> 127\.0\.0\.1:(\d+)/g)];
  assert.equal(rows.length, 3);
  assert.equal(new Set(rows.map(row => row[1])).size, 3);
  assert.equal(new Set(rows.map(row => row[2])).size, 1);
});

test("09 | preflight ends at the headers and health returns JSON", async t => {
  const { request } = await start(t, "09-owasp/server.js");
  const preflight = await request("/api/health", { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("content-length"), null);
  assert.equal(await preflight.text(), "");
  assert.equal((await (await request("/api/health")).json()).ok, true);
});

for (const grace of [1500, 120]) {
  test(`10 | shutdown with ${grace}ms for a 450ms request`, async t => {
    const { request, child, closed, seen } = await start(t, "10-graceful-shutdown/server.js", { GRACE_MS: grace });
    const active = request("/slow?ms=450").then(async r => ({
      status: r.status, body: await r.json(), connection: r.headers.get("connection"),
    })).catch(error => error);
    await seen("450ms started");
    child.kill("SIGTERM");
    await seen("drain 1 in-flight");
    const result = await active;
    const [code, signal] = await closed;
    assert.equal(signal, null);
    if (grace > 450) {
      assert.equal(result.status, 200);
      assert.equal(result.body.sleptMs, 450);
      assert.equal(result.connection, "close");
      assert.equal(code, 0);
    } else {
      assert.ok(result instanceof TypeError, "expected a dropped fetch");
      await seen("grace period expired");
      assert.equal(code, 1);
    }
    t.diagnostic(`client ${result.status ?? "disconnected"}, exit ${code}`);
  });
}

const realtime = "11-realtime-patterns/";
test("11 | short polls get a snapshot", async t => {
  const { request } = await start(t, realtime + "short-polling/server.js");
  const snapshot = await (await request("/api/status")).json();
  assert.ok(Number.isInteger(snapshot.version));
  assert.ok(snapshot.updatedAt && snapshot.polledAt);
});

test("11 | long polls answer immediately when behind, otherwise wait", async t => {
  const { request, seen } = await start(t, realtime + "long-polling/server.js", { HOLD_MS: 80 });
  const poll = async since => (await request("/api/updates?since=" + since)).json();
  const first = await poll(0);
  assert.equal(first.note, "immediate");
  const second = await poll(first.version);
  await seen(`[hold] since=${first.version}`);
  assert.equal(second.note, "timeout");
  assert.equal(second.version, first.version);
});

test("11 | SSE hello and tick agree with their wire IDs", async t => {
  const { request } = await start(t, realtime + "sse/server.js");
  const response = await request("/events");
  assert.match(response.headers.get("content-type"), /^text\/event-stream/);
  let buffer = "";
  const messages = [];
  // A chunk can end halfway through a field or contain several complete events.
  for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += text;
    const frames = buffer.split("\n\n");
    buffer = frames.pop();
    for (const frame of frames) {
      if (!frame.startsWith("id: ")) continue;
      const [id, event, data] = frame.split("\n");
      assert.equal(Number(id.slice(4)), JSON.parse(data.slice(6)).eventId);
      messages.push(event);
    }
    if (messages.length >= 2) break;
  }
  assert.deepEqual(messages.slice(0, 2), ["event: hello", "event: tick"]);
});
