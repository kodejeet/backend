# 07 — Running out of TCP ports

**My prediction** — I see six established rows in `ss` after opening three local connections. Did the demo open twice as many as I asked for?

<details><summary>Check my reasoning</summary>

Both ends live on my machine. For each connection I can pair a client row with the reversed server row. Three pairs give six established socket endpoints. The listening row stands apart. I compare address pairs before counting.

</details>

I try `CONNECTIONS=3 npm run ports` from `code/`. I pick one client port and follow it through connect and close. My output depends on the OS and when I took the snapshot.

## Concept

A TCP connection is identified by a **5-tuple**:

```
(source IP, source port, destination IP, destination port, protocol)
```

A server listening on `:443` can accept many connections because each client has a different source IP/port. But a **client** making many outbound connections to the same destination has only the ephemeral port range to choose from. On Linux the default is roughly `32768–60999` (about 28k ports). If you exhaust it, `connect()` fails with `EADDRNOTAVAIL` or `Cannot assign requested address`.

Ports are also held after close:

- **TIME_WAIT:** the side that closes first waits `2*MSL` (typically 60s) before reusing the 4-tuple.
- **CLOSE_WAIT:** the peer closed but your application has not called `close()` — a normal transition. A growing pile of old entries makes me check for a leak.
- **NAT:** a middlebox may have a much smaller port table than your host.

## Run it

```bash
cd 00-fundamentals-of-backend-engineering/code
npm run ports
```

Then:

```bash
CONNECTIONS=1000 npm run ports
```

## Inspect the system

```bash
# Ephemeral range
cat /proc/sys/net/ipv4/ip_local_port_range

# Socket summary: total, TCP, TIME_WAIT, etc.
ss -s

# All TCP sockets with process info
ss -tanp

# Count sockets by state
ss -tan | awk 'NR>1 {print $1}' | sort | uniq -c | sort -rn

# File descriptor limit (each socket is an fd)
ulimit -n

# Who is connected to a destination?
ss -tan dst 10.0.0.5:5432
```

## What to observe

- Each client gets a different local port.
- The server sees many connections to the same local port `:PORT`, distinguished by the client's source port.
- After the clients close first, their sockets sit in `TIME_WAIT`.
- With 1000 connections, `ss -s` shows a large number of sockets; the kernel may start reusing ports after TIME_WAIT expires.

## Why connection pooling matters

Opening a new database connection per request:

1. burns ephemeral ports,
2. adds TCP + TLS + auth round trips,
3. increases latency and CPU,
4. can exhaust the DB's `max_connections`.

A pool keeps a bounded set of warm connections and lends them to requests. Some protocols can also carry concurrent streams on one connection. Size it from the database's capacity and your concurrency, not "as large as possible".

## Mitigations

| Problem | Mitigation |
|---|---|
| Ephemeral port exhaustion | Connection pooling, fewer short-lived connections, multiple source IPs |
| TIME_WAIT accumulation | Let the server close first when appropriate; tune `tcp_tw_reuse` carefully; use keep-alive |
| FD exhaustion | Raise `ulimit -n`, fix leaks, monitor `ss -s` |
| NAT table exhaustion | Reduce connection churn, use long-lived connections, scale out |
| DB connection limits | Pool + queue + backpressure; PgBouncer for Postgres |

> `net.ipv4.tcp_tw_reuse=1` can help with outbound connections in some workloads, but it is not a universal fix. Understand the semantics before changing sysctls.

## Questions

1. Why can a server accept 100k connections on one port while a client cannot open 100k connections to one destination?
2. Which side enters TIME_WAIT, and why does it wait?
3. What is the difference between TIME_WAIT and CLOSE_WAIT?
4. How does a connection pool reduce port pressure?
5. Why might a NAT gateway run out of ports before your server does?

## Going further

- Matching note: [Running out of TCP ports](../../notes/11-running-out-of-tcp-ports.md)
- [Cloudflare — How to stop running out of ephemeral ports](https://blog.cloudflare.com/how-to-stop-running-out-of-ephemeral-ports-and-start-to-love-long-lived-connections/)
- [RFC 9293 — TCP](https://www.rfc-editor.org/rfc/rfc9293)
- [Linux `ss` man page](https://man7.org/linux/man-pages/man8/ss.8.html)
- [PostgreSQL — Connection pools](https://www.postgresql.org/docs/current/runtime-config-connection.html)
