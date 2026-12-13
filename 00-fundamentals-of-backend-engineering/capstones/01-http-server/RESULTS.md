# Capstone 01 — benchmark results

> Historical run. These numbers use the original requested duration as the denominator. The [current harness](bench/run.js) measures from the first worker start through the last completion. I rerun both sides with the same harness before comparing. [Check the arithmetic](../check-clock.js).

Two hand-written HTTP/1.1 servers, same routes and same response bytes, driven by the same client. The goal is not to crown a language. It is to measure the cost of two concurrency models on one machine and to practise building a benchmark that is actually valid.

Raw data: [`bench/results.json`](bench/results.json)

## Machine and method

| | |
|---|---|
| CPU | 13th Gen Intel Core i5-1334U, 12 threads |
| RAM | 15 GiB |
| OS | Linux 7.0.0-44-generic, x64 |
| Server CPU | pinned with `taskset`: CPU 0 for 1-core runs, CPUs 0–3 for the 4-core run |
| Go parallelism | `GOMAXPROCS=1` or `4` to match the pinning |
| Client | 4 Node load-generator processes, pinned to separate CPUs (1–4 or 4–7) |
| Connections | 64 keep-alive connections total (16 per client process) |
| Payload | `GET /health`, static in-memory JSON, no I/O, no TLS |
| Measurement | 1 s warmup, 5 s measured, 3 runs, median reported |
| Errors | 0 in every run |

The client processes pin to different CPUs so they do not compete with the server or with each other. Latency samples from all client processes are merged before computing percentiles.

## Results (median of 3 runs)

| Run | RPS | p50 | p99 | Peak RSS |
|---|---:|---:|---:|---:|
| Node, 1 core | 66,836 | 0.86 ms | 2.10 ms | 80.5 MB |
| Go, 1 core | 91,804 | 0.69 ms | 1.55 ms | 13.8 MB |
| Go, 4 cores | 155,440 | 0.37 ms | 1.12 ms | 15.9 MB |

Run-to-run RPS range:

- Node 1-core: 63,406 – 74,034
- Go 1-core: 87,189 – 100,220
- Go 4-core: 149,127 – 169,003

At one core each, Go moved **~37% more requests per second**, with **~20% lower p50**, **~26% lower p99**, and **~5.9× lower resident memory**. Go on four cores reached **1.69×** its one-core result.

Code size: Node server is 462 lines; Go server is 625 lines. Go is more explicit (types, error returns, manual header sorting), but the difference is not extreme.

## Two benchmark bugs worth more than the numbers

### 1. The server cap was measuring itself

The first run reported exactly **12,800 rps** for every runtime and exactly **64 errors** — one per connection. The cause was `MAX_REQUESTS_PER_CONNECTION=1000`: each of the 64 clients completed 1,000 requests and was then closed by the server. 64 × 1,000 ÷ 5 s = 12,800.

That is a correct safety feature and a useless benchmark. The harness now sets the cap to 1,000,000 for benchmark runs. A benchmark that produces suspiciously round numbers is usually measuring a limit you forgot about.

### 2. One client process made the Go server look slower

With a single Node load generator, Go on four cores reported **57k–62k rps**, *below* Go on one core. The server was not the bottleneck; the client was. A single Node event loop could not generate enough concurrent requests to saturate four Go cores, so adding server capacity only increased queueing and latency.

The harness now starts four pinned client processes and merges their samples. That fixed the direction and produced a credible scaling result. Four client processes may still be the ceiling for the 4-core run: p50 improved to 0.37 ms, which suggests the server had headroom left. Treat 155k rps as a **lower bound**, not Go's maximum.

## What the numbers do and do not show

What they support:

- For tiny, allocation-heavy responses, Go's goroutine-per-connection model has higher throughput per core than Node's single event loop in this implementation.
- Go's resident memory is much lower here, mostly because it does not carry Node's V8 heap and per-request JavaScript object overhead.
- Both servers correctly handle keep-alive, pipelining, HEAD, ETag/304, malformed input, oversized headers, and graceful shutdown: **24/24 conformance tests pass** (12 per runtime).

What they do not support:

- A general claim that "Go is 37% faster than Node." This is one workload on one machine.
- Anything about TLS, HTTP/2, compression, request bodies, database access, or real network latency.
- A ceiling for either runtime. The benchmark is loopback-only, 5 seconds long, and the server returns a static in-memory object.
- Precise tail behaviour under overload. At 64 connections neither server is saturated; p99 here is normal-operation latency, not overload latency.
- Peak RSS as a full memory comparison. `VmHWM` is resident peak, not virtual size, and the Go runtime reserves address space it may never touch.

Implementation differences also matter: the Node server chains async handlers per connection, while the Go server handles each connection sequentially in its own goroutine. Both preserve response order, but they are not line-by-line translations.

## Reproduce

```bash
cd 00-fundamentals-of-backend-engineering/capstones/01-http-server
npm test          # 24 conformance tests
npm run bench     # rebuilds Go, runs 3 × (1 s warmup + 5 s measured)
```

Useful overrides:

```bash
RUNS=5 DURATION=10 CONNECTIONS=256 npm run bench
CLIENT_PROCESSES=6 npm run bench
```

## Next experiments

1. Increase connections to 1,000 and watch p99 and RSS. Find the knee.
2. Add slow clients that read one byte at a time; observe write backpressure and memory growth.
3. Test response sizes: 100 B, 16 KiB, 1 MiB. Throughput should become bandwidth-bound; p99 should expose copies and buffering.
4. Disable keep-alive and measure the cost of connection setup.
5. Add TLS and compare handshake cost for new vs resumed sessions.
6. Run `perf stat`, `strace -c`, and `ss -s` during the load test; connect the syscall counts to the throughput numbers.
7. Replace the Node clients with a native multi-threaded generator (`wrk`, `hey`, or a small Go program) to find the real 4-core ceiling.
8. Compare goroutine-per-connection against a bounded Go worker pool under overload. Measure latency, not just RPS.

The point of the exercise is the loop: hypothesis → harness → number → explanation → next question. The two bugs above are the best evidence that the loop is working.
