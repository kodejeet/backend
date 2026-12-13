"use strict";

// Build Go, start each runtime, run the same load generator, and report
// throughput / tail latency / peak RSS.
//
// Fairness:
//   - same machine, payload, connections, warmup, and duration
//   - server pinned to CPU 0 for the single-core comparison
//   - Go gets GOMAXPROCS=1 for that comparison
//   - the load generator is pinned to the remaining CPUs
//   - a separate Go run uses four CPUs to show scaling (labeled, not compared
//     as if it had the same resources)

const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const net = require("node:net");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const NODE_DIR = path.join(ROOT, "node");
const GO_DIR = path.join(ROOT, "go");
const GO_BIN = path.join(GO_DIR, "bin", "http-server");
const LOADGEN = path.join(__dirname, "loadgen.js");
const RESULTS_FILE = path.join(__dirname, "results.json");

const RUNS = Number(process.env.RUNS || 3);
const DURATION = Number(process.env.DURATION || 5);
const WARMUP = Number(process.env.WARMUP || 1);
const CONNECTIONS = Number(process.env.CONNECTIONS || 64);

const cpuCount = os.cpus().length;
const CLIENT_PROCESSES = Math.max(
  1,
  Math.min(Number(process.env.CLIENT_PROCESSES || 4), Math.max(1, cpuCount - 1)),
);
const canPin = (() => {
  if (process.platform !== "linux") return false;
  return spawnSync("taskset", ["-c", "0", "true"], { stdio: "ignore" }).status === 0;
})();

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

function serverCommand(runtime, cpus) {
  const base =
    runtime === "node"
      ? [process.execPath, path.join(NODE_DIR, "server.js")]
      : [GO_BIN];

  if (canPin && cpus) return { command: "taskset", args: ["-c", cpus, ...base] };
  return { command: base[0], args: base.slice(1) };
}

function loadgenCommand(port, cpus, connections) {
  const base = [
    process.execPath,
    LOADGEN,
    "--port",
    String(port),
    "--connections",
    String(connections),
    "--duration",
    String(DURATION),
    "--warmup",
    String(WARMUP),
    "--json",
    "--raw",
  ];
  if (canPin && cpus) return { command: "taskset", args: ["-c", cpus, ...base] };
  return { command: base[0], args: base.slice(1) };
}

function connectionsFor(index) {
  const base = Math.floor(CONNECTIONS / CLIENT_PROCESSES);
  return base + (index < CONNECTIONS % CLIENT_PROCESSES ? 1 : 0);
}

function percentile(sorted, fraction) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * fraction));
  return sorted[index];
}

async function waitForHealth(port, child, logs) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`server exited early\n${logs()}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(250),
      });
      if (response.ok) return;
    } catch {
      // not listening yet
    }
    await delay(50);
  }
  throw new Error(`server did not become healthy\n${logs()}`);
}

async function startServer(config) {
  const port = await freePort();
  const { command, args } = serverCommand(config.runtime, config.serverCpus);

  const child = spawn(command, args, {
    cwd: config.runtime === "node" ? NODE_DIR : GO_DIR,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      SHUTDOWN_GRACE_MS: "1000",
      LOG_REQUESTS: "0",
      // The default cap is a correctness/DoS guard. Leaving it at 1000 during
      // a benchmark would make every connection stop at 1000 requests and
      // measure the cap instead of throughput.
      MAX_REQUESTS_PER_CONNECTION: "1000000",
      ...config.env,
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
    delay(2000).then(() => server.child.kill("SIGKILL")),
  ]);
}

async function runLoadgen(port, config, index, connections) {
  // One process per CPU keeps clients from competing with each other or with
  // the server. A single Node process cannot saturate a multi-core Go server.
  const clientCpus = canPin ? String(config.serverCores + index) : null;
  const { command, args } = loadgenCommand(port, clientCpus, connections);
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });

  const [code] = await once(child, "close");
  if (code !== 0) throw new Error(`loadgen failed (${code})\n${stderr}`);

  const line = stdout.trim().split("\n").filter(Boolean).pop();
  if (!line) throw new Error(`loadgen produced no output\n${stderr}`);
  return JSON.parse(line);
}

async function runLoadgenPool(port, config) {
  const workers = await Promise.all(
    Array.from({ length: CLIENT_PROCESSES }, (_, index) =>
      runLoadgen(port, config, index, connectionsFor(index)),
    ),
  );

  const latencies = [];
  let requests = 0;
  let errors = 0;

  for (const worker of workers) {
    requests += worker.requests;
    errors += worker.errors;
    // push(...array) overflows the stack for hundreds of thousands of samples.
    for (const latency of worker.latencies) latencies.push(latency);
  }
  latencies.sort((a, b) => a - b);

  // The clients start at slightly different times and drain after the deadline.
  const start = Math.min(...workers.map(w => w.startedAtMs));
  const end = Math.max(...workers.map(w => w.startedAtMs + w.elapsedSeconds * 1000));
  const elapsedSeconds = (end - start) / 1000;
  return {
    requests,
    errors,
    elapsedSeconds,
    rps: requests / elapsedSeconds,
    latencyMs: {
      p50: percentile(latencies, 0.5),
      p95: percentile(latencies, 0.95),
      p99: percentile(latencies, 0.99),
      max: latencies.length ? latencies[latencies.length - 1] : 0,
    },
  };
}

function readPeakRssKb(pid) {
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, "utf8");
    const match = /^VmHWM:\s+(\d+)\s+kB$/m.exec(status);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

function median(values) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function lineCount(file) {
  return fs.readFileSync(file, "utf8").split("\n").length;
}

function formatNumber(value, digits = 1) {
  return Number.isFinite(value) ? value.toFixed(digits) : "n/a";
}

function formatMb(kb) {
  return Number.isFinite(kb) ? `${(kb / 1024).toFixed(1)} MB` : "n/a";
}

function buildGo() {
  const result = spawnSync("npm", ["run", "build:go"], { cwd: ROOT, stdio: "inherit" });
  if (result.status !== 0) throw new Error("go build failed");
}

async function main() {
  buildGo();

  const configs = [
    {
      name: "node-1core",
      runtime: "node",
      serverCpus: canPin ? "0" : null,
      serverCores: 1,
      env: {},
    },
    {
      name: "go-1core",
      runtime: "go",
      serverCpus: canPin ? "0" : null,
      serverCores: 1,
      env: { GOMAXPROCS: "1" },
    },
  ];

  if (canPin && cpuCount >= 8) {
    configs.push({
      name: "go-4core",
      runtime: "go",
      serverCpus: "0-3",
      serverCores: 4,
      env: { GOMAXPROCS: "4" },
    });
  }

  const series = configs.map((config) => ({ config, runs: [] }));

  for (let run = 1; run <= RUNS; run += 1) {
    for (const item of series) {
      const { config } = item;
      const server = await startServer(config);

      try {
        const result = await runLoadgenPool(server.port, config);
        const rssKb = readPeakRssKb(server.child.pid);
        item.runs.push({ ...result, rssKb });

        console.log(
          `[run ${run}/${RUNS}] ${config.name.padEnd(11)} ` +
            `rps=${formatNumber(result.rps)} ` +
            `p50=${formatNumber(result.latencyMs.p50, 2)}ms ` +
            `p99=${formatNumber(result.latencyMs.p99, 2)}ms ` +
            `errors=${result.errors} ` +
            `peakRSS=${formatMb(rssKb)}`,
        );
      } finally {
        await stopServer(server);
      }
    }
  }

  const summary = series.map((item) => ({
    name: item.config.name,
    runtime: item.config.runtime,
    serverCpus: item.config.serverCpus,
    serverCores: item.config.serverCores,
    clientProcesses: CLIENT_PROCESSES,
    env: item.config.env,
    runs: item.runs.length,
    medianRps: median(item.runs.map((run) => run.rps)),
    medianP50Ms: median(item.runs.map((run) => run.latencyMs.p50)),
    medianP99Ms: median(item.runs.map((run) => run.latencyMs.p99)),
    medianPeakRssKb: median(item.runs.map((run) => run.rssKb)),
    totalErrors: item.runs.reduce((total, run) => total + run.errors, 0),
  }));

  const payload = {
    generatedAt: new Date().toISOString(),
    machine: {
      platform: `${os.platform()} ${os.release()}`,
      arch: os.arch(),
      cpuModel: os.cpus()[0]?.model || "unknown",
      cpuCount,
      memoryBytes: os.totalmem(),
    },
    settings: {
      connections: CONNECTIONS,
      clientProcesses: CLIENT_PROCESSES,
      durationSeconds: DURATION,
      warmupSeconds: WARMUP,
      runs: RUNS,
      taskset: canPin,
    },
    codeLines: {
      node: lineCount(path.join(NODE_DIR, "server.js")),
      go: lineCount(path.join(GO_DIR, "main.go")),
    },
    primaryComparison: "node-1core vs go-1core (one CPU each)",
    summary,
    results: series.map((item) => ({ name: item.config.name, runs: item.runs })),
  };

  fs.writeFileSync(RESULTS_FILE, `${JSON.stringify(payload, null, 2)}\n`);

  console.log("\nSummary (median of runs)");
  console.log(
    "runtime".padEnd(12) +
      "rps".padStart(10) +
      "p50".padStart(10) +
      "p99".padStart(10) +
      "errors".padStart(9) +
      "peakRSS".padStart(12),
  );
  for (const item of summary) {
    console.log(
      item.name.padEnd(12) +
        formatNumber(item.medianRps).padStart(10) +
        formatNumber(item.medianP50Ms, 2).padStart(10) +
        formatNumber(item.medianP99Ms, 2).padStart(10) +
        String(item.totalErrors).padStart(9) +
        formatMb(item.medianPeakRssKb).padStart(12),
    );
  }
  console.log(`\nRaw results: ${path.relative(process.cwd(), RESULTS_FILE)}`);
}

main().catch((error) => {
  console.error(error.stack || String(error));
  process.exitCode = 1;
});
