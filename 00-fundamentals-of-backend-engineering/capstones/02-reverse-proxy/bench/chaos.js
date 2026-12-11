"use strict";

// Chaos drill: keep steady load on the proxy and kill origins underneath it.
//
// Timeline (seconds from load start):
//   2.0  SIGKILL origin A
//   3.5  SIGKILL origin B      -> every upstream is gone
//   5.5  start origin A again  -> health checks and the circuit must recover
//   8.0  load continues        -> final second must be clean
//
// The proxy is expected to return errors while nothing is available, never to
// hang, and to recover on its own. That is the difference between "it works"
// and "it works when something dies".

const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const net = require("node:net");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const ORIGIN = path.join(__dirname, "origin.js");
const LOADGEN = path.join(__dirname, "loadgen.js");
const PROXY =
  process.env.PROXY === "go"
    ? path.join(ROOT, "go", "bin", "reverse-proxy")
    : path.join(ROOT, "node", "proxy.js");

const LOAD_SECONDS = 10;
const CONNECTIONS_PER_PROCESS = 8;
const CLIENT_PROCESSES = 4;
const KIND = process.env.PROXY === "go" ? "go" : "node";
const OUTPUT = path.join(__dirname, `chaos-results-${KIND}.json`);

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

async function startOrigin(port) {
  const child = spawn(process.execPath, [ORIGIN], {
    cwd: __dirname,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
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

  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`origin exited early\n${output}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(250),
      });
      if (response.ok) return { child, port, logs: () => output };
    } catch {
      // not listening yet
    }
    await delay(50);
  }
  throw new Error(`origin did not become healthy\n${output}`);
}

async function startProxy(ports) {
  const port = await freePort();
  const child = spawn(
    PROXY === path.join(ROOT, "node", "proxy.js") ? process.execPath : PROXY,
    PROXY === path.join(ROOT, "node", "proxy.js") ? [PROXY] : [],
    {
      cwd: PROXY === path.join(ROOT, "node", "proxy.js") ? path.join(ROOT, "node") : path.join(ROOT, "go"),
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(port),
        UPSTREAMS: ports.map((upstreamPort) => `http://127.0.0.1:${upstreamPort}`).join(","),
        HEALTH_INTERVAL_MS: "200",
        HEALTH_TIMEOUT_MS: "300",
        UPSTREAM_TIMEOUT_MS: "1000",
        MAX_RETRIES: "2",
        CIRCUIT_FAILURE_THRESHOLD: "2",
        CIRCUIT_COOLDOWN_MS: "1000",
        SHUTDOWN_GRACE_MS: "1000",
        LOG_REQUESTS: "0",
        ...(PROXY === path.join(ROOT, "go", "bin", "reverse-proxy") ? { GOMAXPROCS: "1" } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let output = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });

  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`proxy exited early\n${output}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/__proxy/health`, {
        signal: AbortSignal.timeout(250),
      });
      if (response.ok) return { child, port, logs: () => output };
    } catch {
      // not listening yet
    }
    await delay(50);
  }
  throw new Error(`proxy did not become healthy\n${output}`);
}

async function stop(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([once(child, "exit"), delay(1500).then(() => child.kill("SIGKILL"))]);
}

async function stats(port) {
  const response = await fetch(`http://127.0.0.1:${port}/__proxy/stats`, {
    signal: AbortSignal.timeout(500),
  });
  return response.json();
}

async function main() {
  const ports = [await freePort(), await freePort()];
  let originA = await startOrigin(ports[0]);
  let originB = await startOrigin(ports[1]);
  const proxy = await startProxy(ports);

  const loaders = [];
  try {
  for (let index = 0; index < CLIENT_PROCESSES; index += 1) {
    const child = spawn(
      process.execPath,
      [
        LOADGEN,
        "--port",
        String(proxy.port),
        "--path",
        "/small",
        "--connections",
        String(CONNECTIONS_PER_PROCESS),
        "--duration",
        String(LOAD_SECONDS),
        "--warmup",
        "1",
        "--json",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    loaders.push({
      child,
      done: once(child, "exit"),
      result: () => JSON.parse(stdout.trim() || "null"),
    });
  }

  const startedAt = Date.now();
  const timeline = [];
  const events = [];
  let killedA = false;
  let killedB = false;
  let restartedA = false;

  while (Date.now() - startedAt < (LOAD_SECONDS + 2) * 1000) {
    const elapsed = (Date.now() - startedAt) / 1000;

    if (elapsed >= 2 && !killedA) {
      killedA = true;
      originA.child.kill("SIGKILL");
      events.push({ at: elapsed, event: "SIGKILL origin A" });
    }
    if (elapsed >= 3.5 && !killedB) {
      killedB = true;
      originB.child.kill("SIGKILL");
      events.push({ at: elapsed, event: "SIGKILL origin B" });
    }
    if (elapsed >= 5.5 && !restartedA) {
      restartedA = true;
      originA = await startOrigin(ports[0]);
      events.push({ at: elapsed, event: "origin A restarted" });
    }

    try {
      const snapshot = await stats(proxy.port);
      timeline.push({
        at: Number(elapsed.toFixed(2)),
        healthy: snapshot.upstreams.filter((upstream) => upstream.healthy).length,
        circuitOpen: snapshot.upstreams.filter((upstream) => upstream.circuitOpen).length,
        requests: snapshot.requests,
        errors: snapshot.errors,
        retries: snapshot.retries,
      });
    } catch (error) {
      timeline.push({ at: Number(elapsed.toFixed(2)), error: error.message });
    }

    await delay(250);
  }

  await Promise.all(loaders.map((loader) => loader.done));
  const load = loaders.map((loader) => loader.result()).filter(Boolean);

  const proxyAlive = proxy.child.exitCode === null;
  const sawAllDown = timeline.some((sample) => sample.healthy === 0);
  const sawErrors = timeline.some(
    (sample, index) =>
      index > 0 && sample.errors > timeline[index - 1].errors && sample.healthy === 0,
  );

  // The last second of actual load: no new proxy-generated errors, and at
  // least one healthy upstream.
  const settled = timeline.filter(
    (sample) => sample.at >= LOAD_SECONDS - 1 && sample.at <= LOAD_SECONDS + 1.5 && sample.healthy !== undefined,
  );
  const recoveryClean =
    settled.length > 0 &&
    settled[settled.length - 1].healthy >= 1 &&
    settled[settled.length - 1].errors === settled[0].errors;

  const clientRequests = load.reduce((total, item) => total + item.requests, 0);
  const clientErrors = load.reduce((total, item) => total + item.errors, 0);

  // Sampling is every 250 ms, so an all-down window is a sample count.
  const allDownSeconds = timeline.filter((sample) => sample.healthy === 0).length * 0.25;
  const restart = events.find((event) => event.event === "origin A restarted");
  const firstHealthy = timeline.find(
    (sample) => restart && sample.at > restart.at && sample.healthy >= 1,
  );
  const recoverySeconds = restart && firstHealthy ? firstHealthy.at - restart.at : null;

  const assertions = [
    { name: "proxy stayed alive", ok: proxyAlive },
    { name: "at least one all-down window observed", ok: sawAllDown },
    { name: "proxy returned errors while all upstreams were down", ok: sawErrors },
    { name: "traffic recovered after origin restart", ok: recoveryClean },
    { name: "some requests still succeeded", ok: clientRequests > 0 },
  ];

  const report = {
    generatedAt: new Date().toISOString(),
    proxy: PROXY,
    kind: KIND,
    loadSeconds: LOAD_SECONDS,
    settings: {
      clientProcesses: CLIENT_PROCESSES,
      connectionsPerProcess: CONNECTIONS_PER_PROCESS,
      healthIntervalMs: 200,
      circuitFailureThreshold: 2,
      circuitCooldownMs: 1000,
      maxRetries: 2,
    },
    events,
    clientTotals: {
      // The load generator counts only 2xx responses as requests; everything
      // else is an error. So these are successes, not attempts.
      successes: clientRequests,
      errors: clientErrors,
      attempts: clientRequests + clientErrors,
    },
    allDownSeconds,
    recoverySeconds,
    assertions,
    timeline,
  };

  fs.writeFileSync(OUTPUT, `${JSON.stringify(report, null, 2)}\n`);

  console.log(`chaos drill against ${path.relative(process.cwd(), PROXY)}`);
  for (const event of events) console.log(`  ${event.at.toFixed(1)}s  ${event.event}`);
  console.log(
    `\n  ok=${clientRequests} errors=${clientErrors} total=${clientRequests + clientErrors}` +
      ` allDown=${allDownSeconds.toFixed(2)}s recovery=${recoverySeconds === null ? "n/a" : `${recoverySeconds.toFixed(2)}s`}` +
      ` proxyAlive=${proxyAlive}`,
  );
  for (const assertion of assertions) {
    console.log(`  ${assertion.ok ? "PASS" : "FAIL"}  ${assertion.name}`);
  }
  console.log(`\nRaw timeline: ${path.relative(process.cwd(), OUTPUT)}`);

  if (assertions.some((assertion) => !assertion.ok)) process.exitCode = 1;
  } finally {
    await stop(proxy.child);
    await stop(originA.child);
    await stop(originB.child);
  }
}

main().catch((error) => {
  console.error(error.stack || String(error));
  process.exitCode = 1;
});
