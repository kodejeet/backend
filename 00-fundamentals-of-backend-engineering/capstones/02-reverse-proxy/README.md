# Capstone 02 — L7 reverse proxy and load balancer

**My prediction** — My proxy has two healthy origins. A returns a 502 for `/fail` and B would return 200. Starting fresh each time, what should I see for a GET and for a POST?

<details><summary>Check my reasoning</summary>

This proxy can retry the GET on B and return 200. It returns the POST's 502 after one attempt. A could have committed a write before the response failed. I count attempts on each origin because a final status alone can't tell me whether a write was replayed.

</details>

From this directory I run `TARGETS=node node --test --test-name-pattern=502 test/proxy.test.js` and find the [origin counters](test/proxy.test.js). I draw the same timeout after a successful database commit. What would make it possible to retry that particular operation safely?

An HTTP/1.1 reverse proxy in Node and Go, built from the standard library. One
contract, two implementations, one conformance suite.

The project is not "forward a request". It is the set of decisions around that
forwarding:

- which upstream gets the request, and what happens when it is unhealthy;
- how long to wait, and what a timeout means for the client;
- when a retry is safe and when it can duplicate a side effect;
- which headers belong to the connection and must not be forwarded;
- how to pass a protocol upgrade through without breaking framing;
- how to stop accepting work without cutting off work already in flight.

## Contract

Both implementations honour the same environment-driven contract.

| Variable | Default | Meaning |
|---|---|---|
| `HOST` | `127.0.0.1` | listen address |
| `PORT` | `8080` | listen port |
| `UPSTREAMS` | required | comma-separated `http://host:port` origins |
| `UPSTREAM_TIMEOUT_MS` | `5000` | deadline for one upstream attempt |
| `MAX_RETRIES` | `2` | extra attempts for retry-safe methods |
| `HEALTH_INTERVAL_MS` | `2000` | active health-check period; `0` disables |
| `HEALTH_TIMEOUT_MS` | `1000` | health-check deadline |
| `CIRCUIT_FAILURE_THRESHOLD` | `3` | consecutive failures before the circuit opens |
| `CIRCUIT_COOLDOWN_MS` | `5000` | how long an open circuit sheds traffic |
| `SHUTDOWN_GRACE_MS` | `5000` | maximum drain time after `SIGTERM`/`SIGINT` |
| `LOG_REQUESTS` | `0` | JSON access logs on stdout |

### Routing and failure policy

- Round-robin over healthy upstreams, skipping upstreams whose circuit is open.
- A health check is `GET /health`; any `2xx` marks the upstream healthy.
- Any `5xx` response counts as a failure (transport errors too); `4xx` responses
  do not. Only `502`, `503`, and `504` responses are retried.
- After `CIRCUIT_FAILURE_THRESHOLD` consecutive failures the upstream is
  skipped for `CIRCUIT_COOLDOWN_MS`. When the cooldown expires, one probe is
  reserved (half-open), so a recovering upstream is not flooded.
- Retries apply only to `GET`, `HEAD`, and `OPTIONS`, never to a method that can
  change state. Each retry goes to a different upstream.
- A failed attempt returns `502`, a deadline returns `504`, and having no usable
  upstream returns `503`. Errors are small JSON bodies.

### Header handling

Hop-by-hop headers are stripped in both directions, including any header named
by the `Connection` header:

```
connection, proxy-connection, keep-alive, proxy-authenticate,
proxy-authorization, te, trailer, transfer-encoding, upgrade
```

Requests gain `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Forwarded-Host`, and
`X-Request-Id` (preserved if the client supplied one). Responses gain
`Via` and `X-Proxy-Upstream` so a client can see which origin answered.

### Upgrade passthrough

`Connection: Upgrade` requests are hijacked and tunnelled byte-for-byte after
forwarding the handshake headers. No HTTP framing is applied to the tunnelled
bytes, so WebSocket works. A tunnel is closed as soon as shutdown begins: unlike
a request, it has no natural completion point.

### Lifecycle

- Internal endpoints live under `/__proxy/`: `health`, `stats`, `upstreams`.
- `SIGTERM`/`SIGINT` closes the listener immediately, marks in-flight responses
  with `Connection: close`, drains them up to `SHUTDOWN_GRACE_MS`, then exits 0.

## Layout

```
node/proxy.js          Node implementation
go/                    Go implementation (main, pool, proxy, upgrade, internal)
test/proxy.test.js     one conformance suite, run against both binaries
bench/                 origin, load generator, comparison harness
package.json           build, test, bench scripts
```

## Run it

```bash
# Build Go automatically and run the tests against both targets.
npm test

# only one implementation
npm run test:node
npm run test:go

# two origins plus the proxy
PORT=9001 node bench/origin.js &
PORT=9002 node bench/origin.js &
PORT=8080 UPSTREAMS=http://127.0.0.1:9001,http://127.0.0.1:9002 node node/proxy.js

curl -i http://127.0.0.1:8080/small
curl -s http://127.0.0.1:8080/__proxy/stats | jq
```

## Test coverage

The suite starts real upstream servers in the test process and the proxy under
test as a child process, then asserts:

1. round-robin distribution across three upstreams;
2. retry of a `502` on a second upstream, with retry accounting;
3. `504` on an upstream deadline;
4. `503` with no healthy upstream, then recovery after health checks pass;
5. hop-by-hop request header stripping and forwarding headers;
6. hop-by-hop response header stripping and `Via`/`X-Proxy-Upstream`;
7. request body streaming to the origin;
8. pass-through of non-2xx statuses (`418`);
9. WebSocket upgrade and bidirectional byte flow;
10. `SIGTERM` draining an in-flight request, `Connection: close`, and refusal of
    new connections after exit.
11. A POST returning 502 reaches exactly one origin even with retries enabled.

## Design notes and tradeoffs

**Health checks are active, not passive.** A proxy that only learns from failed
requests keeps sending traffic to a dead origin. The cost is a background
request per origin per interval, and a health endpoint that must be cheap.

**Retries are method-gated.** Retrying a `POST` after the origin may have
committed is how you create duplicate orders. This proxy only retries
idempotent methods, and the outbox/idempotency key patterns are the correct
solution for unsafe ones (see `learning-notes` note 03).

**A timeout is not a cancellation guarantee.** When the proxy returns `504`,
the origin may still be working. `UPSTREAM_TIMEOUT_MS` protects the proxy and
the client; it does not roll back the origin's side effect.

**Circuit breaking is per process.** With N proxy replicas, each learns
independently and each spends its own probe budget. A shared health view would
need a control plane; local state is enough at this size.

**Backpressure is inherited.** Bodies are streamed, not buffered, so a slow
client slows the upstream response read instead of growing proxy memory. The
flip side is that many slow clients consume sockets and goroutines/file
descriptors; real deployments need connection limits.

**Retry after headers are sent is impossible.** Once the response has started,
the proxy can only destroy the connection. That is why the retry decision is
made from the status line before any bytes are written.

## What I'd do next

- Add per-upstream concurrency limits and a bounded queue, so overload produces
  fast `503`s instead of latency growth.
- Add hedging for tail latency, with a strict budget and no retry on unsafe
  methods.
- Replace process-local health with a shared control plane and outlier
  ejection based on observed latency.
- Add HTTP/2 (and gRPC) upstream support, plus `CONNECT` tunnelling.
- Add OpenTelemetry spans around selection, connect, first byte, and body copy.

## Results

See [RESULTS.md](RESULTS.md) for throughput, tail latency, memory, and the
benchmark's validity caveats.
