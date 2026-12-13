"use strict";

// Compare three shapes of the same request path:
//
//   direct      client -> origin
//   node-proxy  client -> node proxy -> origin
//   go-proxy    client -> go proxy   -> origin
//
// Fairness:
//   - the origin is pinned to CPU 0 in every configuration
//   - the proxy gets CPU 2 (or 2-5 for the Go scaling run) to itself; CPUs 0
//     and 1 are SMT siblings on this machine, so 0+1 would share one core
//   - four load-generator processes own the last four CPUs, so the clients do
//     not contend with each other or with the servers
//   - same payload (128 bytes, explicit Content-Length), 64 keep-alive
//     connections, warmup and duration for every run
//   - the direct run is the baseline; percentages are relative to it

const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const net = require("node:net");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const NODE_PROXY = path.join(ROOT, "node", "proxy.js");
const GO_PROXY = path.join(ROOT, "go", "bin", "reverse-proxy");
const ORIGIN = path.join(__dirname, "origin.js");
const LOADGEN = path.join(__dirname, "loadgen.js");
const RESULTS_FILE = path.join(__dirname, "results.json");

const RUNS = Number(process.env.RUNS || 3);
const DURATION = Number(process.env.DURATION || 5);
const WARMUP = Number(process.env.WARMUP || 2);
const CONNECTIONS = Number(process.env.CONNECTIONS || 64);
const TARGET_PATH = process.env.TARGET_PATH || "/small";

const cpuCount = os.cpus().length;
const CLIENT_PROCESSES = Math.max(
  1,
  Math.min(Number(process.env.CLIENT_PROCESSES || 4), Math.max(1, cpuCount - 1)),
);

const canPin = (() => {
  if (process.platform !== "linux") return false;
  return spawnSync("taskset", ["-c", "0", "true"], { stdio: "ignore" }).status === 0;
})();

const ORIGIN_CPUS = "0";
const PROXY_CPUS = "2";
const PROXY_CPUS_4 = "2-5";
const CLIENT_CPUS = Array.from({ length: CLIENT_PROCESSES }, (_, index) =>
  String(cpuCount - CLIENT_PROCESSES + index),
);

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

function pinned(command, args, cpus) {
  if (canPin && cpus) return { command: "taskset", args: ["-c", cpus, command, ...args] };
  return { command, args };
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

function median(values) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

async function startProcess(name, command, args, options) {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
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

  const endpoint = options.healthPath;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`${name} exited early (${child.exitCode})\n${output}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${options.port}${endpoint}`, {
        signal: AbortSignal.timeout(250),
      });
      if (response.ok) return { name, child, port: options.port, logs: () => output };
    } catch {
      // not listening yet
    }
    await delay(50);
  }

  throw new Error(`${name} did not become healthy\n${output}`);
}

async function stopProcess(process) {
  if (!process || process.child.exitCode !== null) return;
  process.child.kill("SIGTERM");
  await Promise.race([
    once(process.child, "exit"),
    delay(2000).then(() => process.child.kill("SIGKILL")),
  ]);
  if (process.child.exitCode === null && process.child.signalCode === null) {
    await once(process.child, "exit");
  }
}

async function startStack(config) {
  const originPort = await freePort();
  const originCommand = pinned(process.execPath, [ORIGIN], ORIGIN_CPUS);
  const origin = await startProcess("origin", originCommand.command, originCommand.args, {
    cwd: __dirname,
    env: { HOST: "127.0.0.1", PORT: String(originPort) },
    port: originPort,
    healthPath: "/health",
  });

  if (!config.proxy) {
    return { config, targetPort: originPort, processes: [origin] };
  }

  const proxyPort = await freePort();
  const base =
    config.proxy === "node"
      ? [process.execPath, [NODE_PROXY]]
      : [GO_PROXY, []];

  const proxyCommand = pinned(base[0], base[1], config.proxyCpus);
  const proxy = await startProcess("proxy", proxyCommand.command, proxyCommand.args, {
    cwd: config.proxy === "node" ? path.join(ROOT, "node") : path.join(ROOT, "go"),
    env: {
      HOST: "127.0.0.1",
      PORT: String(proxyPort),
      UPSTREAMS: `http://127.0.0.1:${originPort}`,
      HEALTH_INTERVAL_MS: "5000",
      HEALTH_TIMEOUT_MS: "500",
      UPSTREAM_TIMEOUT_MS: "5000",
      MAX_RETRIES: "2",
      LOG_REQUESTS: "0",
      SHUTDOWN_GRACE_MS: "1000",
      ...config.env,
    },
    port: proxyPort,
    healthPath: "/__proxy/health",
  });

  return { config, targetPort: proxyPort, processes: [origin, proxy] };
}

async function stopStack(stack) {
  for (const process of [...stack.processes].reverse()) {
    await stopProcess(process);
  }
}

async function runLoadgen(port, index, connections) {
  const clientCpus = canPin ? CLIENT_CPUS[index % CLIENT_CPUS.length] : null;
  const { command, args } = pinned(
    process.execPath,
    [
      LOADGEN,
      "--port",
      String(port),
      "--path",
      TARGET_PATH,
      "--connections",
      String(connections),
      "--duration",
      String(DURATION),
      "--warmup",
      String(WARMUP),
      "--json",
      "--raw",
    ],
    clientCpus,
  );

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

async function runLoadgenPool(port) {
  const workers = await Promise.all(
    Array.from({ length: CLIENT_PROCESSES }, (_, index) =>
      runLoadgen(port, index, connectionsFor(index)),
    ),
  );

  const latencies = [];
  let requests = 0;
  let errors = 0;

  for (const worker of workers) {
    requests += worker.requests;
    errors += worker.errors;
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

// Laptop CPUs change clock with power state and heat. Recording it keeps the
// numbers honest: a run at 1.3 GHz and a run at 4.6 GHz are not comparable.
function readCpuFreqMhz(cpu) {
  try {
    const khz = Number(
      fs.readFileSync(`/sys/devices/system/cpu/cpu${cpu}/cpufreq/scaling_cur_freq`, "utf8"),
    );
    return khz / 1000;
  } catch {
    return null;
  }
}

function parseCpuList(value) {
  if (!value) return [];
  if (!value.includes("-")) return [Number(value)];
  const [start, end] = value.split("-").map(Number);
  return Array.from({ length: end - start + 1 }, (_, index) => start + index);
}

// The governor is powersave on this host, so clock varies second to second.
// Sample during the run instead of taking one misleading snapshot at the end.
async function runWithFrequencySampling(port, cpus, run) {
  const samples = [];
  const timer = setInterval(() => {
    const freqs = cpus.map(readCpuFreqMhz).filter(Number.isFinite);
    if (freqs.length > 0) samples.push(freqs.reduce((a, b) => a + b, 0) / freqs.length);
  }, 200);

  try {
    const result = await run(port);
    const average = samples.length
      ? samples.reduce((a, b) => a + b, 0) / samples.length
      : null;
    return { ...result, avgServerFreqMhz: average };
  } finally {
    clearInterval(timer);
  }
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
    { name: "direct", proxy: null },
    { name: "node-proxy", proxy: "node", proxyCpus: PROXY_CPUS, env: {} },
    { name: "go-proxy-1core", proxy: "go", proxyCpus: PROXY_CPUS, env: { GOMAXPROCS: "1" } },
  ];

  if (canPin && cpuCount >= 8) {
    configs.push({
      name: "go-proxy-4core",
      proxy: "go",
      proxyCpus: PROXY_CPUS_4,
      env: { GOMAXPROCS: "4" },
    });
  }

  const series = configs.map((config) => ({ config, runs: [] }));

  for (let run = 1; run <= RUNS; run += 1) {
    for (const item of series) {
      const stack = await startStack(item.config);
      try {
        const serverCpus = [0, ...parseCpuList(item.config.proxyCpus)];
        const result = await runWithFrequencySampling(stack.targetPort, serverCpus, runLoadgenPool);
        const rssKb = stack.processes.reduce(
          (total, process) => total + (readPeakRssKb(process.child.pid) || 0),
          0,
        );
        const processRss = stack.processes.map((process) => ({
          name: process.name,
          peakRssKb: readPeakRssKb(process.child.pid),
        }));
        item.runs.push({ ...result, rssKb, processRss });

        console.log(
          `[run ${run}/${RUNS}] ${item.config.name.padEnd(16)} ` +
            `rps=${formatNumber(result.rps)} ` +
            `p50=${formatNumber(result.latencyMs.p50, 2)}ms ` +
            `p99=${formatNumber(result.latencyMs.p99, 2)}ms ` +
            `errors=${result.errors} ` +
            `RSS=${formatMb(rssKb)} ` +
            `freq=${formatNumber(result.avgServerFreqMhz, 0)}MHz`,
        );
      } finally {
        await stopStack(stack);
      }
    }
  }

  const summary = series.map((item) => ({
    name: item.config.name,
    proxy: item.config.proxy,
    proxyCpus: item.config.proxyCpus || null,
    env: item.config.env,
    runs: item.runs.length,
    medianRps: median(item.runs.map((run) => run.rps)),
    medianP50Ms: median(item.runs.map((run) => run.latencyMs.p50)),
    medianP95Ms: median(item.runs.map((run) => run.latencyMs.p95)),
    medianP99Ms: median(item.runs.map((run) => run.latencyMs.p99)),
    medianRssKb: median(item.runs.map((run) => run.rssKb)),
    medianOriginRssKb: median(
      item.runs.map((run) => run.processRss.find((p) => p.name === "origin")?.peakRssKb),
    ),
    medianProxyRssKb: median(
      item.runs.map((run) => run.processRss.find((p) => p.name === "proxy")?.peakRssKb),
    ),
    medianServerFreqMhz: median(item.runs.map((run) => run.avgServerFreqMhz)),
    totalErrors: item.runs.reduce((total, run) => total + run.errors, 0),
  }));

  const direct = summary.find((item) => item.name === "direct");
  for (const item of summary) {
    item.rpsVsDirect = direct && direct.medianRps
      ? (item.medianRps / direct.medianRps - 1) * 100
      : null;
    item.addedP50Ms = direct ? item.medianP50Ms - direct.medianP50Ms : null;
    item.addedP99Ms = direct ? item.medianP99Ms - direct.medianP99Ms : null;
  }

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
      path: TARGET_PATH,
      connections: CONNECTIONS,
      clientProcesses: CLIENT_PROCESSES,
      clientCpus: canPin ? CLIENT_CPUS : [],
      originCpus: canPin ? ORIGIN_CPUS : null,
      proxyCpus: canPin ? PROXY_CPUS : null,
      durationSeconds: DURATION,
      warmupSeconds: WARMUP,
      runs: RUNS,
      taskset: canPin,
    },
    primaryComparison: "direct vs node-proxy vs go-proxy-1core, one CPU each",
    codeLines: {
      node: fs.readFileSync(path.join(ROOT, "node", "proxy.js"), "utf8").split("\n").length,
      go: fs
        .readdirSync(path.join(ROOT, "go"))
        .filter((name) => name.endsWith(".go"))
        .reduce(
          (total, name) =>
            total + fs.readFileSync(path.join(ROOT, "go", name), "utf8").split("\n").length,
          0,
        ),
    },
    summary,
    results: series.map((item) => ({ name: item.config.name, runs: item.runs })),
  };

  fs.writeFileSync(RESULTS_FILE, `${JSON.stringify(payload, null, 2)}\n`);

  console.log("\nSummary (median of runs, one CPU per server component)");
  console.log(
    "configuration".padEnd(17) +
      "rps".padStart(10) +
      "vsDirect".padStart(11) +
      "p50".padStart(9) +
      "+p50".padStart(8) +
      "p99".padStart(9) +
      "+p99".padStart(8) +
      "RSS".padStart(10),
  );
  for (const item of summary) {
    console.log(
      item.name.padEnd(17) +
        formatNumber(item.medianRps).padStart(10) +
        `${formatNumber(item.rpsVsDirect, 1)}%`.padStart(11) +
        formatNumber(item.medianP50Ms, 2).padStart(9) +
        formatNumber(item.addedP50Ms, 2).padStart(8) +
        formatNumber(item.medianP99Ms, 2).padStart(9) +
        formatNumber(item.addedP99Ms, 2).padStart(8) +
        formatMb(item.medianRssKb).padStart(10),
    );
  }
  console.log(`\nRaw results: ${path.relative(process.cwd(), RESULTS_FILE)}`);
}

main().catch((error) => {
  console.error(error.stack || String(error));
  process.exitCode = 1;
});
