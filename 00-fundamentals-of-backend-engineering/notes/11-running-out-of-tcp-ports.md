# Running out of TCP Ports

**My prediction** — A pool keeps ten connections to Postgres open. I run 10,000 queries one after another through it. Assuming no reconnects, how many local TCP ports does the pool need at once?

<details><summary>Check my reasoning</summary>

Ten for those ten simultaneous connections to the same destination from one source address. A query can take a turn on an existing connection. If all ten are busy, my next query can queue for a free one even with thousands of unused ports.

</details>

I start [lab 07](../code/07-tcp-ports/README.md) with three clients. I circle the field that changes on every line, then estimate the effect of adding three more application processes each with its own ten-connection pool.

---

## 1. The 4-tuple

Every TCP connection is identified by four values:

```text
(source IP, source port, destination IP, destination port)
```

```mermaid
flowchart LR
    C1["10.0.0.5:54321"] --> S["10.0.0.9:5432"]
    C2["10.0.0.5:54322"] --> S
    C3["10.0.0.5:54323"] --> S
    N["Source IP + destination are fixed<br/>→ only the source port varies"]
```

If your app connects to the **same** destination (one database, one broker), the only variable is the **source port**. The kernel picks it from the ephemeral range.

---

## 2. The ephemeral port range

```bash
sysctl net.ipv4.ip_local_port_range
# net.ipv4.ip_local_port_range = 32768 60999
```

In this example the inclusive range gives me `60999 - 32768 + 1 = 28,232` candidate ports. I read the range on my own machine before plugging in numbers.

```text
max new connections/sec ≈ ephemeral_ports / time_a_port_is_unusable
```

If each closed connection sits in `TIME_WAIT` for 60 seconds:

```text
28,232 / 60 ≈ 470 new connections/sec
```

I only get that estimate for a single source IP and destination IP/port, one new connection per request, negligible active time, all candidate ports available and no early reuse. Twenty requests on a warm connection already break the one-to-one assumption. I measure new connections and completed requests separately.

---

## 3. Why TIME_WAIT exists

The side that closes first enters `TIME_WAIT` for **2 × MSL** (on Linux, ~60 seconds).

Reasons:

1. **Late duplicate segments** from the old connection must not be mistaken for the new one.
2. **The final ACK** can be retransmitted if the peer's FIN retransmits.

```mermaid
stateDiagram-v2
    [*] --> ESTABLISHED
    ESTABLISHED --> FIN_WAIT_1: active close (FIN)
    FIN_WAIT_1 --> FIN_WAIT_2: ACK
    FIN_WAIT_2 --> TIME_WAIT: FIN
    TIME_WAIT --> CLOSED: 2 × MSL
    ESTABLISHED --> CLOSE_WAIT: passive close (FIN)
    CLOSE_WAIT --> LAST_ACK: close()
    LAST_ACK --> CLOSED: ACK
```

For an ordinary orderly close I expect `TIME_WAIT` on the active closer. During a simultaneous close both endpoints can enter it. [TCP close sequences](https://www.rfc-editor.org/rfc/rfc9293.html#section-3.6)

---

## 4. Symptoms

| Symptom | Meaning |
|---|---|
| `connect: Cannot assign requested address` (`EADDRNOTAVAIL`) | No ephemeral ports left |
| `bind: Address already in use` (`EADDRINUSE`) | Port is bound/in use (different problem) |
| Random connection timeouts | SYN dropped, NAT table full, or port exhaustion |
| High `TIME_WAIT` count | Short-lived connections churning |
| NAT gateway errors / drops | The NAT device exhausted its port mapping table |
| p99 latency spikes under load | Connections queue behind port allocation |

```bash
ss -s
ss -tan state time-wait | wc -l
ss -tan state time-wait '( dport = :5432 )' | wc -l
cat /proc/sys/net/ipv4/ip_local_port_range
```

---

## 5. The usual culprits

1. **New connection per request** to a database or HTTP API.
2. **No keep-alive** on outbound HTTP clients.
3. **gRPC channel per call** instead of a shared channel.
4. **Sidecars/proxies** opening a new upstream connection per request.
5. **NAT** — many pods behind one NAT IP share the port space.
6. **High churn** — short-lived connections closed by the client.
7. **Connection leaks** — sockets not closed.

```mermaid
flowchart TD
    A["Request arrives"] --> B{"Pooled connection?"}
    B -- No --> C["socket() + connect()"]
    C --> D["Ephemeral port consumed"]
    D --> E["Request done → close()"]
    E --> F["TIME_WAIT 60s"]
    F --> G{"Ports available?"}
    G -- No --> H["EADDRNOTAVAIL / timeouts"]
    G -- Yes --> A
    B -- Yes --> I["Reuse existing connection"]
    I --> A
```

---

## 6. Fixes, in order of impact

### 1. Connection pooling

One pool of long-lived connections replaces thousands of short-lived ones.

```text
Before: 1 request = 1 TCP connection = 1 ephemeral port
After:  1 pool = N connections, reused for millions of requests
```

- **Postgres:** PgBouncer, or a pool in the app (HikariCP, `pgxpool`, SQLAlchemy pool).
- **HTTP:** `keep-alive` + a pooled client (`requests.Session`, `httpx.Client`, Go `http.Transport`, Node `undici` Agent).
- **gRPC:** one `ManagedChannel` per target, reused.
- **Redis:** one pool, not one connection per command.

### 2. Multiplexing

HTTP/2 and gRPC multiplex many requests over **one** TCP connection. QUIC/HTTP/3 does the same over UDP. This removes the per-request port cost entirely.

### 3. Keep-alive

```http
Connection: keep-alive
```

Reuse the socket for multiple requests. Watch idle timeouts on the server/LB.

### 4. Reduce churn

- Don't close and reopen connections in a loop.
- Batch requests.
- Use a message queue for fire-and-forget work.

### 5. Multiple source IPs / NAT scaling

If you genuinely need more than 28k concurrent outbound connections to one destination:

- add more source IPs (each has its own port space)
- scale the NAT gateway
- use multiple destinations (sharding)

### 6. Tune the port range (limited help)

```bash
sysctl -w net.ipv4.ip_local_port_range="10000 65535"
```

This increases the pool but does not fix churn. It can also collide with services listening on low ports.

### 7. `tcp_tw_reuse` (careful)

```bash
sysctl -w net.ipv4.tcp_tw_reuse=1
```

Allows reusing `TIME_WAIT` sockets for **outbound** connections when TCP timestamps make it safe. It does not eliminate the underlying churn, and it can confuse old peers. `tcp_tw_recycle` was removed from Linux 4.12 — do not use it.

---

## 7. NAT: the hidden bottleneck

Your app may have ports, but the NAT device in front of it may not.

- A NAT maps `(private IP, private port)` → `(public IP, public port)`.
- The public port space is finite (~64k per public IP).
- Idle mappings expire (often 30–300s).
- Many pods/containers share one NAT IP → contention.

Symptoms: connections to external services time out, but internal connections work. Fix: scale NAT, use multiple egress IPs, pool connections, or use a proxy.

---

## 8. Quick math for capacity planning

| Scenario | Connections/sec to one destination |
|---|---|
| New connection per request, 60s TIME_WAIT | ~470/s |
| New connection per request, 120s TIME_WAIT | ~235/s |
| Pool of 100 connections | Limited by pool throughput, not ports |
| HTTP/2, 1 connection, 100 streams | No per-request port cost |

I check the rate of new connections, the destination and reuse before I blame the port range. A pool can move the bottleneck to the time spent waiting for a free connection.

---

## 9. Commands

```bash
# Port range
sysctl net.ipv4.ip_local_port_range

# Socket summary
ss -s

# TIME_WAIT count (all, and to Postgres)
ss -tan state time-wait | wc -l
ss -tan state time-wait '( dport = :5432 )' | wc -l

# Who is connecting where
ss -tanp | head

# Kernel counters
nstat -az | grep -Ei 'timewait|port|nat'

# TIME_WAIT duration is fixed at 60s on Linux; tcp_fin_timeout is FIN_WAIT_2
sysctl net.ipv4.tcp_fin_timeout net.ipv4.tcp_tw_reuse
```

---

## 10. Further reading

- Cloudflare: How to stop running out of ephemeral ports (and love long-lived connections) — <https://blog.cloudflare.com/how-to-stop-running-out-of-ephemeral-ports-and-start-to-love-long-lived-connections/>
- RFC 9293 — TCP: <https://www.rfc-editor.org/rfc/rfc9293>
- `ip(7)` — <https://man7.org/linux/man-pages/man7/ip.7.html>
- `tcp(7)` — <https://man7.org/linux/man-pages/man7/tcp.7.html>
- Linux IP sysctl reference — <https://www.kernel.org/doc/Documentation/networking/ip-sysctl.txt>
- PgBouncer — <https://www.pgbouncer.org/>
- Envoy connection pooling — <https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/connection_pooling>
- HTTP/2 multiplexing — <https://hpbn.co/http2/>
