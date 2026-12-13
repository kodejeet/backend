# HTTP Graceful Connection Shutdown

**My prediction** — My server stopped accepting connections. A client still got a 200 after that point. Did the drain fail?

<details><summary>Check my reasoning</summary>

An accepted request can finish after I close the listener. I want the in-flight client to get its full response. I check a fresh connection separately. A refusal happens before HTTP. A 503 requires the request to reach a handler capable of sending one.

</details>

I run [the two deadlines](../code/10-graceful-shutdown/README.md). I mark the request start, signal, final byte or disconnect, and process exit on one line. If my graph only showed exit codes, which old bug would I have missed?

---

## 1. The goal

When a server shuts down (deploy, scale-in, crash recovery), you want:

- **No dropped requests** — in-flight work completes.
- **No 502/503 spikes** — the load balancer stops routing before the process exits.
- **No connection resets** — clients see a clean close, not `ECONNRESET`.
- **No data loss** — DB writes and queue acks finish.
- **Fast exit** — don't hang forever on idle keep-alive sockets.

```mermaid
stateDiagram-v2
    [*] --> Serving
    Serving --> Draining: SIGTERM / shutdown signal
    Draining --> Closing: in-flight = 0 or timeout
    Closing --> [*]: exit 0
    Serving --> Forced: timeout exceeded
    Forced --> [*]: exit 1
```

---

## 2. The correct shutdown sequence

```mermaid
sequenceDiagram
    participant K as Orchestrator
    participant P as Pod / process
    participant L as Load balancer
    participant C as Client
    K->>P: SIGTERM
    K->>L: remove endpoint (async)
    P->>P: readiness = false
    L-->>C: stop sending new requests
    P->>P: stop accepting new connections
    P->>P: drain in-flight requests
    P->>P: close idle keep-alive connections
    P->>P: close DB pool / flush telemetry
    P-->>K: exit 0
```

### Step by step

1. **Receive the signal** — `SIGTERM` (Kubernetes, systemd) or a shutdown endpoint.
2. **Fail readiness** — stop advertising the instance as healthy.
3. **Wait for endpoint removal** — load balancers and kube-proxy are eventually consistent.
4. **Stop accepting** — close the listener; new connections are refused or routed elsewhere.
5. **Drain** — let in-flight requests finish; stop reading new requests on existing connections.
6. **Close idle connections** — keep-alive sockets that aren't doing work shouldn't block exit.
7. **Close dependencies** — DB pool, Redis, message consumer, telemetry.
8. **Exit 0** — or exit 1 if the drain timed out.

---

## 3. Kubernetes: the race you must handle

Kubernetes does **not** remove the pod from endpoints and send `SIGTERM` in a strict order. They happen in parallel:

```text
Pod marked Terminating
├── Endpoint controller removes the pod from Endpoints/EndpointSlice (async)
└── kubelet runs preStop hook, then sends SIGTERM
```

If your app exits immediately on `SIGTERM`, the load balancer may still send it traffic for a few seconds → 502s.

### The fix: `preStop` sleep + readiness

```yaml
spec:
  terminationGracePeriodSeconds: 30
  containers:
    - name: api
      image: example/api:1.2.3
      ports:
        - containerPort: 8080
      readinessProbe:
        httpGet:
          path: /healthz
          port: 8080
        periodSeconds: 5
      lifecycle:
        preStop:
          exec:
            command: ["sh", "-c", "sleep 5"]
```

- `preStop` runs **before** `SIGTERM`. The 5-second sleep gives the endpoint controller and kube-proxy time to stop routing.
- `terminationGracePeriodSeconds` must cover **preStop + drain + cleanup**. If preStop sleeps 5s and requests can take 20s, 30s is barely enough.
- The readiness probe should fail as soon as shutdown starts, so no new traffic is sent.

> A more robust pattern: the `preStop` hook calls an HTTP endpoint that flips readiness to false, then sleeps. That makes the intent explicit and testable.

---

## 4. HTTP/1.1

HTTP/1.1 uses persistent connections by default. On shutdown:

- Send `Connection: close` on the response to tell the client not to reuse the socket.
- Stop accepting new requests on existing connections.
- After the response, half-close the connection (`shutdown(SHUT_WR)`) and drain the client's remaining bytes.
- Close idle keep-alive connections immediately — they have no work in flight.

```http
HTTP/1.1 200 OK
Content-Length: 42
Connection: close
```

Nginx calls the post-response drain **lingering close** (`lingering_close`, `lingering_time`, `lingering_timeout`). It prevents RST from discarding a response the client hasn't read yet.

---

## 5. HTTP/2: GOAWAY

HTTP/2 has an explicit shutdown frame: **GOAWAY**.

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    S-->>C: GOAWAY(last_stream_id = 101)
    Note over C,S: Streams > 101 were not processed — client retries elsewhere
    S-->>C: finish streams ≤ 101
    S-->>C: GOAWAY(last_stream_id = 2^31 - 1)
    S->>C: close TCP connection
```

- The first `GOAWAY` tells the client the highest stream ID the server will process.
- Streams above that ID can be safely retried on another connection.
- After a grace period, a second `GOAWAY` with `last_stream_id = 2^31 - 1` tells the client no more streams will be accepted, then the connection closes.
- `PING` frames can be used to check whether the peer is still alive.

Go's `http.Server.Shutdown` sends GOAWAY for HTTP/2 connections and waits for active streams. It does **not** wait for hijacked connections (WebSockets).

---

## 6. HTTP/3

HTTP/3 runs over QUIC. Shutdown uses:

- **GOAWAY** on the control stream (same idea as HTTP/2).
- **CONNECTION_CLOSE** to terminate the QUIC connection.
- QUIC's draining state, where the endpoint stops sending and waits for in-flight data to be acknowledged.

Because QUIC connections are identified by a connection ID (not a 4-tuple), they can survive NAT rebinding — but shutdown still needs an explicit drain.

---

## 7. Load balancers

The proxy in front of your app has its own drain behavior:

| Proxy | Setting |
|---|---|
| **AWS ALB** | Deregistration delay (default 300s) |
| **NGINX** | `worker_shutdown_timeout` |
| **Envoy** | `drain_time`, `parent_shutdown_time` |
| **HAProxy** | `timeout server`, graceful stop |
| **Kubernetes Service** | Endpoint removal (eventually consistent) |

The rule: **the load balancer must stop sending traffic before the app stops accepting it.** Otherwise, requests hit a closed socket.

```mermaid
flowchart LR
    A["Mark unhealthy"] --> B["LB stops routing<br/>(deregistration delay)"]
    B --> C["App stops accepting"]
    C --> D["Drain in-flight"]
    D --> E["Exit"]
```

---

## 8. Code examples

### Go

```go
srv := &http.Server{Addr: ":8080", Handler: mux}

go func() {
    if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
        log.Fatal(err)
    }
}()

stop := make(chan os.Signal, 1)
signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT)
<-stop

// Stop accepting, close idle connections, wait for active requests.
ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
defer cancel()

if err := srv.Shutdown(ctx); err != nil {
    log.Printf("graceful shutdown timed out: %v", err)
}

// Only now close the DB pool and other dependencies.
db.Close()
```

`Shutdown` does not wait for hijacked connections (WebSockets). Track those separately and close them explicitly after a drain period.

### Node.js

```js
const server = app.listen(8080);
let shuttingDown = false;

process.on("SIGTERM", () => {
  if (shuttingDown) return;
  shuttingDown = true;

  // Stop new connections; callback fires when all connections end.
  server.close(async (err) => {
    await db.end();
    process.exit(err ? 1 : 0);
  });

  // Don't let idle keep-alive sockets block exit.
  server.closeIdleConnections?.();

  // Hard deadline.
  setTimeout(() => process.exit(1), 25_000).unref();
});
```

### NGINX

```nginx
worker_shutdown_timeout 25s;
```

### Envoy

```yaml
drain_time: 30s
```

---

## 9. Long-lived connections

WebSockets, SSE, gRPC streams, and long-polling don't "finish" on their own.

- Track them separately from normal requests.
- On shutdown, send a close frame / `GOAWAY` / SSE `event: close`.
- Give clients a reconnect hint (`Retry-After`, jittered backoff).
- After the drain deadline, close forcefully.
- Don't let a single idle WebSocket hold the process open forever.

```mermaid
flowchart TD
    A["SIGTERM"] --> B["Stop new WS connections"]
    B --> C["Send close frame to clients"]
    C --> D["Wait drain timeout"]
    D --> E["Force close remaining sockets"]
    E --> F["Exit"]
```

---

## 10. Common mistakes

| Mistake | Result | Fix |
|---|---|---|
| No `SIGTERM` handler | Process exits immediately, requests dropped | Handle `SIGTERM`/`SIGINT` |
| `process.exit()` inside the handler | No drain | Wait for `server.close` callback |
| Closing the DB pool first | In-flight requests fail | Drain HTTP, then close dependencies |
| Grace period shorter than requests | Forced kill | Set grace > max request time |
| Readiness stays healthy | LB keeps routing | Fail readiness on shutdown |
| No `preStop` sleep | Race with endpoint removal | Sleep 5–10s or call a drain endpoint |
| Ignoring keep-alive sockets | Process hangs until grace period | Close idle connections |
| Waiting on WebSockets forever | Never exits | Explicit close + timeout |
| No load balancer drain | 502s during deploy | Deregistration delay / drain time |
| Background jobs not tracked | Work lost | WaitGroup / job drain |

---

## 11. Checklist

- [ ] `SIGTERM` and `SIGINT` handled.
- [ ] Readiness fails before shutdown.
- [ ] `preStop` sleep or drain endpoint configured.
- [ ] `terminationGracePeriodSeconds` > preStop + drain + cleanup.
- [ ] Listener closed; new connections refused.
- [ ] In-flight requests tracked and awaited.
- [ ] Idle keep-alive connections closed.
- [ ] HTTP/2 GOAWAY sent; HTTP/3 GOAWAY/CONNECTION_CLOSE.
- [ ] WebSockets/SSE/gRPC streams closed with a deadline.
- [ ] DB pool, cache, queue consumers closed after HTTP drain.
- [ ] Load balancer deregistration delay configured.
- [ ] Forced-exit timeout exists.
- [ ] Tested with `kubectl delete pod` under load.

---

## 12. Further reading

- RFC 9112 §9.6 — HTTP/1.1 connection close: <https://www.rfc-editor.org/rfc/rfc9112#section-9.6>
- RFC 9113 §6.8 — HTTP/2 GOAWAY: <https://www.rfc-editor.org/rfc/rfc9113#section-6.8>
- RFC 9114 §5.2 — HTTP/3 GOAWAY: <https://www.rfc-editor.org/rfc/rfc9114#section-5.2>
- Kubernetes pod termination: <https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination>
- Go `http.Server.Shutdown`: <https://pkg.go.dev/net/http#Server.Shutdown>
- Node.js `server.close`: <https://nodejs.org/api/http.html#serverclosecallback>
- NGINX `worker_shutdown_timeout`: <https://nginx.org/en/docs/ngx_core_module.html#worker_shutdown_timeout>
- Envoy draining: <https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/operations/draining>
- Google Cloud: Kubernetes terminating with grace — <https://cloud.google.com/blog/products/containers-kubernetes/kubernetes-best-practices-terminating-with-grace>
- AWS ALB deregistration delay: <https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-target-groups.html#deregistration-delay>
