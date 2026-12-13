"use strict";

// A zero-dependency HTTP/1.1 load generator.
//
// Each worker owns one keep-alive connection and issues one request at a time.
// That measures request/response latency without pipelining: the target is the
// variable, the client and payload stay the same.

const net = require("node:net");
const { performance } = require("node:perf_hooks");

function parseArgs(argv) {
  const options = {
    host: "127.0.0.1",
    port: 8080,
    path: "/small",
    connections: 64,
    duration: 5,
    warmup: 1,
    timeout: 5,
    json: false,
    raw: false,
  };

  for (let index = 2; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--json") {
      options.json = true;
      continue;
    }
    if (flag === "--raw") {
      options.raw = true;
      continue;
    }
    const value = argv[index + 1];
    index += 1;

    switch (flag) {
      case "--host":
        options.host = value;
        break;
      case "--port":
        options.port = Number(value);
        break;
      case "--path":
        options.path = value;
        break;
      case "--connections":
        options.connections = Number(value);
        break;
      case "--duration":
        options.duration = Number(value);
        break;
      case "--warmup":
        options.warmup = Number(value);
        break;
      case "--timeout":
        options.timeout = Number(value);
        break;
      default:
        throw new Error(`unknown flag: ${flag}`);
    }
  }

  if (!Number.isInteger(options.port) || options.port <= 0) throw new Error("invalid --port");
  if (!Number.isInteger(options.connections) || options.connections <= 0) {
    throw new Error("invalid --connections");
  }
  if (!(options.duration > 0)) throw new Error("invalid --duration");
  if (!(options.warmup >= 0)) throw new Error("invalid --warmup");
  if (!options.path.startsWith("/")) throw new Error("--path must start with /");

  return options;
}

function parseResponse(buffer) {
  const headerEnd = buffer.indexOf("\r\n\r\n");
  if (headerEnd === -1) return null;

  const head = buffer.subarray(0, headerEnd).toString("latin1");
  const statusMatch = /^HTTP\/1\.[01] (\d{3})/.exec(head);
  if (!statusMatch) throw new Error("invalid status line");

  const lengthMatch = /\r\ncontent-length:\s*(\d+)/i.exec(head);
  if (!lengthMatch) throw new Error("response is not length-delimited");
  const bodyLength = Number(lengthMatch[1]);

  const total = headerEnd + 4 + bodyLength;
  if (buffer.length < total) return null;

  return {
    status: Number(statusMatch[1]),
    body: buffer.subarray(headerEnd + 4, total),
    rest: buffer.subarray(total),
  };
}

class Worker {
  constructor(id, options, stats) {
    this.id = id;
    this.options = options;
    this.stats = stats;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.waiter = null;
    this.closed = false;
    this.requestBytes = Buffer.from(
      `GET ${options.path} HTTP/1.1\r\nHost: ${options.host}\r\nConnection: keep-alive\r\n\r\n`,
    );
  }

  async connect() {
    this.socket = net.connect({ host: this.options.host, port: this.options.port });
    this.socket.setNoDelay(true);

    this.socket.on("data", (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.pump();
    });
    this.socket.on("error", (error) => this.fail(error));
    this.socket.on("close", () => this.fail(new Error("connection closed")));

    await new Promise((resolve, reject) => {
      this.socket.once("connect", resolve);
      this.socket.once("error", reject);
    });
  }

  readResponse() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        reject(new Error("request timeout"));
      }, this.options.timeout * 1000);

      this.waiter = {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };

      this.pump();
    });
  }

  pump() {
    if (!this.waiter) return;
    let parsed;
    try {
      parsed = parseResponse(this.buffer);
    } catch (error) {
      this.fail(error);
      return;
    }
    if (!parsed) return;

    this.buffer = parsed.rest;
    const waiter = this.waiter;
    this.waiter = null;
    waiter.resolve(parsed);
  }

  fail(error) {
    if (this.closed) return;
    this.closed = true;
    if (this.waiter) {
      const waiter = this.waiter;
      this.waiter = null;
      waiter.reject(error);
    }
  }

  async run(deadline, record) {
    while (!this.closed && performance.now() < deadline) {
      const startedAt = performance.now();
      this.socket.write(this.requestBytes);

      let response;
      try {
        response = await this.readResponse();
      } catch {
        this.stats.errors += 1;
        break;
      }

      const elapsedMs = performance.now() - startedAt;
      if (response.status !== 200) {
        this.stats.errors += 1;
        continue;
      }

      this.stats.requests += 1;
      if (record) this.stats.latencies.push(elapsedMs);
    }
  }

  close() {
    this.closed = true;
    if (this.socket) this.socket.destroy();
  }
}

async function runPhase(options, seconds, record) {
  const stats = { requests: 0, errors: 0, latencies: [] };
  if (seconds <= 0) return stats;

  const workers = Array.from(
    { length: options.connections },
    (_, index) => new Worker(index, options, stats),
  );

  try {
    await Promise.all(workers.map((worker) => worker.connect()));
    // If a late completion counts, the time to finish it counts too.
    const start = performance.now();
    const deadline = start + seconds * 1000;
    await Promise.all(workers.map((worker) => worker.run(deadline, record)));
    stats.elapsedSeconds = (performance.now() - start) / 1000;
    stats.startedAtMs = performance.timeOrigin + start;
  } finally {
    for (const worker of workers) worker.close();
  }

  return stats;
}

function percentile(sorted, fraction) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * fraction));
  return sorted[index];
}

async function main() {
  const options = parseArgs(process.argv);
  const target = `http://${options.host}:${options.port}${options.path}`;

  await runPhase(options, options.warmup, false);
  const measured = await runPhase(options, options.duration, true);
  measured.latencies.sort((a, b) => a - b);

  const result = {
    target,
    connections: options.connections,
    durationSeconds: options.duration,
    startedAtMs: measured.startedAtMs,
    elapsedSeconds: measured.elapsedSeconds,
    warmupSeconds: options.warmup,
    requests: measured.requests,
    errors: measured.errors,
    rps: measured.requests / measured.elapsedSeconds,
    latencyMs: {
      p50: percentile(measured.latencies, 0.5),
      p95: percentile(measured.latencies, 0.95),
      p99: percentile(measured.latencies, 0.99),
      max: measured.latencies.length ? measured.latencies[measured.latencies.length - 1] : 0,
    },
    // Optional samples let a multi-process harness merge distributions.
    ...(options.raw ? { latencies: measured.latencies } : {}),
  };

  if (options.json) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }

  console.log(`target=${target} connections=${options.connections} duration=${options.duration}s elapsed=${result.elapsedSeconds.toFixed(3)}s`);
  console.log(
    `requests=${result.requests} rps=${result.rps.toFixed(1)} errors=${result.errors}`,
  );
  console.log(
    `latency_ms p50=${result.latencyMs.p50.toFixed(2)} p95=${result.latencyMs.p95.toFixed(2)} ` +
      `p99=${result.latencyMs.p99.toFixed(2)} max=${result.latencyMs.max.toFixed(2)}`,
  );
}

main().catch((error) => {
  console.error(error.stack || String(error));
  process.exitCode = 1;
});
