# Labs — Fundamentals of Backend Engineering

Runnable, **zero-dependency** Node.js labs that turn the course notes into things you can observe with `curl`, `openssl`, `ss`, and a browser. Every lab is small enough to read in one sitting and is heavily commented.

> These are study labs, not production code. They deliberately expose secrets, use self-signed certificates, and implement protocol details by hand so you can see what a framework normally hides.

## Requirements

- Node.js **18+** (tested on Node 24)
- `curl`, `openssl`, `ss` (Linux; macOS has similar tools)
- Optional: Docker + PostgreSQL 16 for the SQL lab

No `npm install` is needed. Each lab uses only Node built-ins.

## Lab map

| # | Lab | What it demonstrates | Run |
|---|-----|----------------------|-----|
| 01 | [Request journey](01-request-journey/) | Bytes arrive on a socket, HTTP is parsed by hand, response is serialized | `npm run journey` |
| 02 | [HTTP routing](02-http-routing/) | Routing, JSON serialization, validation, status codes without a framework | `npm run http` |
| 03 | [HTTPS / TLS](03-https-tls/) | TLS handshake, certificates, TLS 1.2 vs 1.3, HSTS | `npm run https` |
| 04 | [JWT auth](04-jwt-auth/) | JWT structure, HS256 signing, verification, `alg=none` defence | `npm run jwt` |
| 05 | [Threads](05-threads/) | Event-loop blocking, worker threads, child processes, libuv pool | `npm run threads:worker` |
| 06 | [WebSocket](06-websocket/) | Upgrade handshake, frame format, masking, ping/pong | `npm run websocket` |
| 07 | [TCP ports](07-tcp-ports/) | Ephemeral ports, 5-tuples, `TIME_WAIT`, connection pooling | `npm run ports` |
| 08 | [PostgreSQL COUNT](08-postgres-count/) | Exact vs estimated counts, MVCC, `EXPLAIN (ANALYZE, BUFFERS)` | see [README](08-postgres-count/README.md) |
| 09 | [OWASP controls](09-owasp/) | Headers, validation, rate limits, session cookies, safe errors | `npm run owasp` |
| 10 | [Graceful shutdown](10-graceful-shutdown/) | Draining connections, `SIGTERM`, keep-alive, deadlines | `npm run shutdown` |
| 11 | [Realtime patterns](11-realtime-patterns/) | Short polling, long polling, SSE, and how they compare to WebSockets | `npm run polling:short` |
| — | [Proxy configs](configs/) | nginx, HAProxy, and Envoy snippets for TLS + WebSocket upgrades | read the files |

## Suggested order

1. **Request path:** 01 → 02 → 03
2. **Execution:** 05 → 07 → 10
3. **Realtime:** 11 → 06
4. **Data and security:** 08 → 04 → 09

Each lab folder has its own `README.md` with:

- the concept in one paragraph,
- the exact commands to run and observe,
- questions to answer,
- links to the matching note and further reading.

## Ports used

| Lab | Port(s) |
|-----|---------|
| 01 request journey | 8080 |
| 02 HTTP routing | 8080 |
| 03 HTTPS / TLS | 8443 (HTTPS), 8080 (HTTP redirect) |
| 04 JWT auth | 8080 |
| 06 WebSocket | 8081 |
| 09 OWASP | 8080 |
| 10 graceful shutdown | 8080 |
| 11 polling / SSE | 8080, 8082, 8083 |

Only run one lab on a port at a time, or override with `PORT=...`.

## Conventions in the code

- `// WHY:` comments explain a design decision.
- `// OBSERVE:` comments tell you what to watch in the terminal, browser, or packet capture.
- `// PROD:` comments point out what a production system would add.
- Secrets are read from environment variables where practical; demo fallbacks are clearly marked.

## Official course code

The instructor's own examples live at <https://github.com/hnasr/backend-course-code>. This pack does **not** copy that repository; it reimplements the ideas in small, self-contained labs and links to the original for comparison. If you have the downloaded course code, put it beside this folder (uncommitted) and diff the two.
