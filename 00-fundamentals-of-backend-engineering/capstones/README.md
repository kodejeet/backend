# Capstones — build the backend, don't just read about it

I have two working systems here. The others on the ladder are project ideas. I start by running the same case against both languages and explaining the behavior in terms of one connection.

```bash
# From capstones/ with Node 24 and Go 1.22+
(cd 01-http-server && npm test)
(cd 02-reverse-proxy && npm test)
node check-clock.js
```

Each `npm test` builds its Go target. I use `npm run test:node` for a Node-only run. I expect 12 cases per language for HTTP and 11 for the proxy. [My timing check](check-clock.js) measures the cost of waiting for the last response. I keep the original benchmark reports as historical observations.

## Rules

1. **No frameworks** for the core protocol/server work. Standard library only.
2. Every capstone ships with:
   - a conformance test suite,
   - a benchmark with recorded numbers,
   - at least one failure/chaos drill,
   - a README with design decisions and tradeoffs,
   - a short "what I'd do next" section.
3. Implement the same system in **Node and Go** where it teaches something. Compare throughput, tail latency, memory, code size, and operational complexity.
4. Finish before starting the next one. A finished small system beats five abandoned ones.
5. Write down the result. If you can't explain it, you don't own it yet.

## Ladder

| # | Capstone | Core ideas | Node | Go |
|---|---|---|---|---|
| 01 | HTTP/1.1 server | parsing, keep-alive, pipelining, ETag, limits, graceful shutdown | ✅ | ✅ |
| 02 | L7 reverse proxy / load balancer | upstream pools, health checks, timeouts, retries, circuit breaking, WebSocket upgrade | ✅ | ✅ |
| 03 | Append-only key-value store | WAL, `fsync`, crash recovery, compaction, TTL, LRU | planned | planned |
| 04 | Job queue | visibility timeout, idempotency, retries + jitter, dead-letter queue | planned | planned |
| 05 | Auth service | scrypt/Argon2, sessions vs JWT, refresh rotation, CSRF, RBAC, rate limits | planned | planned |
| 06 | Observability + deploy | Prometheus, OpenTelemetry, dashboards, CI/CD, TLS, runbook, postmortem | planned | planned |
| 07 | Mini Redis / Raft / storage engine (pick one) | RESP, persistence, consensus, or B-tree/LSM internals | — | planned |

Capstone 01 is complete: two servers, 24 conformance tests, a multi-process benchmark harness, and [measured results](01-http-server/RESULTS.md).

Capstone 02 is complete: one proxy contract, two implementations, 22 shared
conformance tests, a chaos drill, and [measured results](02-reverse-proxy/RESULTS.md).

## 12-week schedule at ~4 hours/day

| Week | Work |
|---|---|
| 1 | Capstone 01 in Node and Go; conformance tests; load generator |
| 2 | Benchmark both, break them, write `RESULTS.md`; read Node/Go networking internals |
| 3 | Capstone 02: proxy core, upstream pool, timeouts |
| 4 | Capstone 02: health checks, retries, circuit breaker, WebSocket upgrade, benchmark |
| 5 | Capstone 03: WAL, `fsync`, recovery |
| 6 | Capstone 03: compaction, TTL, LRU, crash tests, benchmark |
| 7 | Capstone 04: queue, workers, visibility timeout |
| 8 | Capstone 04: retries, idempotency, DLQ, crash tests, benchmark |
| 9 | Capstone 05: password hashing, sessions/JWT, CSRF, RBAC |
| 10 | Capstone 05: rate limits, lockout, audit logs, OWASP tests |
| 11 | Capstone 06: metrics, traces, dashboards, CI/CD, deploy |
| 12 | Load test, inject failures, write runbook + postmortem; source-code reading notes |

Four hours/day is 28 hours/week. Protect the build time: roughly 1 hour reading, 2 hours building, 30 minutes testing/measuring, 30 minutes writing.

## Definition of done

A capstone is done when:

- the happy path works,
- malformed input is rejected safely,
- timeouts and size limits are enforced,
- `SIGTERM` drains in-flight work,
- tests pass from a clean checkout,
- a benchmark is recorded on this machine,
- one failure was injected and explained,
- the README explains the design and the tradeoffs.

## Benchmarking rules

- Same machine, same client, same payload, same connection count.
- Warm up before measuring.
- Report p50, p95, p99, throughput, errors, and RSS — not just RPS.
- Pin the server to one CPU (`taskset -c 0`, `GOMAXPROCS=1`) for a fair single-core comparison. Then measure Go with all cores separately and label it clearly.
- Never compare numbers from different machines or different payloads.
- Save the raw JSON next to the writeup.

## Start here

[`01-http-server`](01-http-server/) — build an HTTP/1.1 server with no framework, test it with raw sockets, and benchmark Node against Go.
