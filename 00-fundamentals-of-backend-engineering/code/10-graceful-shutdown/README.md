# 10 — HTTP graceful connection shutdown

**My prediction** — I give a 450 ms request only 120 ms of grace right after it starts. My supervisor says the process exited cleanly. What must I check on the client before trusting that result?

<details><summary>Check my reasoning</summary>

Did it get a complete 200 and the body? Destroying the last socket can unblock the ordinary close callback, even though the response was lost. Here the deadline path sets the failure status first. I expect a disconnect and exit 1. With 1,500 ms of grace I expect a complete body and exit 0.

</details>

I find the line that sets the failure status in [the deadline callback](server.js). I move it after socket destruction on paper and draw which callback might win.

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

## I time the deploy

From `code/` I run the two shutdown cases in [labs.test.js](../test/labs.test.js).

```bash
node --test --test-name-pattern=shutdown test/labs.test.js
```

Each test starts a private child, waits for `450ms started` in the log and sends `SIGTERM` to that process. Sending the signal before the handler starts would test a different thing.

| Grace after the signal | Client waiting for `/slow?ms=450` | Exit |
|---|---|---|
| 1,500 ms | 200, `sleptMs: 450`, `Connection: close` | 0 |
| 120 ms | socket closes before the response | 1 |

I can see the race in [server.js](server.js). The deadline destroys the last socket. That can unblock the normal close callback before the fallback timer exits with code 1. The old client lost its response while the process reported success. I record the failure **before** destroying anything.

## I try a second client

In one terminal in `code/` I run `GRACE_MS=10000 node 10-graceful-shutdown/server.js`. In another I run

```bash
curl -i 'http://127.0.0.1:8080/slow?ms=5000'
```

Once I see `started` I press Ctrl+C once in the server terminal. While the first request drains I use a third terminal for `curl -i http://127.0.0.1:8080/health`.

The fresh connection can be refused. [Node closes the listener](https://nodejs.org/api/http.html#serverclosecallback), so my handler never sees it. A request that still reaches the handler on an accepted connection during the drain gets the `503` branch. An idle keep-alive socket may already be gone. A client that got an error after sending a write still needs to find out whether the write committed.

## Kubernetes / production notes

Here is a deployment sketch. The local test covers the Node process only. I budget time for the hook and the drain together, and check when traffic actually stops arriving.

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
