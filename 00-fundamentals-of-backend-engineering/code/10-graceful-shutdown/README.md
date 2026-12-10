# 10 — HTTP graceful connection shutdown

## Concept

A deploy sends `SIGTERM`. If the process exits immediately:

- in-flight requests are cut off,
- clients see connection resets,
- load balancers may still send traffic to the dying instance,
- keep-alive connections hold resources until the OS times out.

Graceful shutdown is a sequence:

1. **Deregister** from the load balancer / mark unready.
2. **Stop accepting** new connections.
3. **Drain** in-flight requests.
4. **Close idle keep-alive** sockets.
5. **Force-close** after a deadline.
6. **Exit** with the right status code.

The order matters. If you close the listener before deregistering, the load balancer keeps sending requests to a socket that no longer accepts them.

## Run it

```bash
cd 00-fundamentals-of-backend-engineering/code
npm run shutdown
```

In another terminal:

```bash
curl -s localhost:8080/health

# Start a slow request, then send SIGTERM while it is in flight
curl -s 'localhost:8080/slow?ms=5000' &
sleep 1
kill -TERM $(pgrep -f '10-graceful-shutdown/server.js')
```

Watch the server log. The slow request should finish with `200`; new requests should get `503`; the process should exit after the last response.

Try a request that outlives the grace period:

```bash
GRACE_MS=2000 npm run shutdown
curl -s 'localhost:8080/slow?ms=10000' &
sleep 0.5
kill -TERM $(pgrep -f '10-graceful-shutdown/server.js')
```

The server force-closes after 2s and exits `1`.

## Keep-alive experiment

```bash
# Reuse one connection for several requests
curl -v --keepalive-time 60 localhost:8080/health localhost:8080/health
```

While the connection is idle, send `SIGTERM`. `server.closeIdleConnections()` should close it immediately, while active requests continue.

## Kubernetes / production notes

A typical pod lifecycle:

```yaml
lifecycle:
  preStop:
    exec:
      command: ["sh", "-c", "sleep 5"]   # let the LB deregister first
terminationGracePeriodSeconds: 30
```

- Readiness probe should fail once shutdown starts; do not rely on the process exiting to remove it from endpoints.
- `preStop` sleep gives the control plane time to stop routing.
- `terminationGracePeriodSeconds` must be **greater** than your drain deadline.
- For HTTP/2, send `GOAWAY` and let streams finish. Node's `http2` server has `session.goaway()`.
- For WebSockets/long-lived streams, either close with a reconnect hint or wait for a bounded drain.
- Make shutdown idempotent: a second `SIGTERM` should not restart the timer or crash.
- Exit non-zero if the deadline is exceeded so the orchestrator can alert.

## What to observe

- `Connection: close` on responses during shutdown.
- `503` + `Retry-After` for requests that arrive on an existing keep-alive connection after shutdown starts.
- In-flight count in the logs.
- The force-close message when `GRACE_MS` is exceeded.

## Questions

1. Why is `server.close()` not enough on its own?
2. What is the difference between `closeIdleConnections()` and `closeAllConnections()`?
3. Why should the load balancer deregister before the process stops accepting?
4. How does HTTP/2 `GOAWAY` differ from closing the TCP connection?
5. What should happen to a WebSocket connection during a deploy?

## Going further

- Matching note: [HTTP graceful connection shutdown](../../notes/14-http-graceful-shutdown.md)
- [Node.js — `server.close`](https://nodejs.org/api/http.html#serverclosecallback)
- [Kubernetes — Pod lifecycle](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/)
- [Google — graceful shutdown](https://cloud.google.com/architecture/graceful-shutdown)
- [RFC 9113 — HTTP/2 GOAWAY](https://www.rfc-editor.org/rfc/rfc9113#name-goaway)
