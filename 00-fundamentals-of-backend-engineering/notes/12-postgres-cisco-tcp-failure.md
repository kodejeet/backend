# Postgres Failure Caused by a Cisco Router (TCP Issue)

**My prediction** — My first query after ten idle minutes fails. Reconnecting fixes it. Am I ready to blame the router?

<details><summary>Check my reasoning</summary>

I have evidence about an idle connection and a fresh one. A pool can hand me a stale socket, the database can close an idle session, or a device along the path can expire state. I compare the same query on a fresh and an idle connection and line up pool checkout, server receipt and close times.

</details>

I sketch a failing timeline. If the delay happens before checkout, which network theory immediately gets weaker? I use [the socket lab](../code/07-tcp-ports/README.md) to name the exact connection I am talking about.

---

## 1. The pattern

A backend talks to Postgres through a router/firewall (often a Cisco device doing NAT, stateful inspection, or routing). Everything works in staging. In production:

- Queries randomly hang or fail with `server closed the connection unexpectedly`.
- `psql` works from one host but not another.
- Small queries succeed; large result sets stall.
- Connections die after an idle period.
- Restarting the app "fixes" it for a while.

The lecture title gives me a lead. I have no incident logs for that particular outage. This is a hypothetical diagnosis. I keep three alternatives open until I have timings.

| If I find… | I check next |
|---|---|
| Delay before I obtain a connection | Pool wait time and checkout count |
| PostgreSQL sees the query waiting for a lock | Blocking transaction and lock duration |
| Reused idle connections fail while fresh ones work | Connection lifetime and idle timeout along the path |

```mermaid
flowchart LR
    A["App server<br/>10.0.1.10"] --> R["Cisco router<br/>NAT / firewall / routing"]
    R --> P["Postgres<br/>10.0.2.20:5432"]
    A -.->|"TCP keepalive / query"| R
    R -.->|"state expired? MTU drop?<br/>asymmetric route?"| P
```

---

## 2. Candidate causes along the path

### A. NAT / firewall idle timeout

A stateful device tracks each TCP flow. If the flow is idle longer than its timeout, the device silently drops the state. The app still thinks the socket is open; the next query goes into a black hole.

Typical symptoms:

- Failure after an idle period (minutes).
- The app eventually gets a timeout or `EOF`.
- Reconnecting works.
- Postgres logs may show nothing, or `could not receive data from client: Connection reset by peer`.

### B. MTU / MSS / PMTUD blackhole

The path MTU is smaller than 1500 (VPN, GRE, PPPoE, MPLS). Large packets are dropped, but the ICMP "Fragmentation Needed" message is blocked. Small queries work; large rows/results hang.

Typical symptoms:

- `SELECT 1` works; fetching a large row hangs.
- TLS handshake may fail (large certificate).
- `ping -M do -s 1472` fails.

### C. Stateful inspection / TCP normalization

The router rewrites or validates sequence numbers, window scaling, SACK, or timestamps. Bugs or strict settings can cause:

- retransmits and stalls,
- PAWS (Protection Against Wrapped Sequences) drops,
- checksum errors if offload is misconfigured.

### D. Asymmetric routing

The request goes through the firewall, but the reply takes a different path. The stateful device sees only half the flow and drops it.

### E. NAT port exhaustion

Many app instances share one public IP. The router runs out of NAT translations. New connections fail or time out.

### F. Device overload / packet loss

The router's CPU or control plane is saturated; forwarding suffers. You see retransmits and latency spikes that correlate with network events, not database load.

---

## 3. Diagnose it

### On the app host

```bash
# Is the socket alive? Retransmits? RTT?
ss -ti dst 10.0.2.20:5432

# Path MTU
ping -M do -s 1472 10.0.2.20
tracepath 10.0.2.20

# Path and loss
mtr -rw 10.0.2.20

# Capture both sides
sudo tcpdump -i any -nn -s0 'host 10.0.2.20 and tcp port 5432'
```

### On the database

```sql
-- Who is connected, and what are they doing?
SELECT pid, usename, client_addr, state, wait_event_type, wait_event,
       now() - state_change AS state_age, query
FROM pg_stat_activity
ORDER BY state_age DESC;

-- Is the server logging disconnects?
SHOW log_connections;
SHOW log_disconnections;
```

### Compare captures

For an authorized lab I compare both ends of the same connection during the same time window. A missing segment narrows down where to look. I check the capture interface, packet loss in the capture itself and address translation before blaming a device.

```bash
# On both hosts
sudo tcpdump -i any -nn -w /tmp/pg.pcap 'tcp port 5432'
```

Open both in Wireshark and compare sequence numbers, retransmits, and resets.

---

## 4. Fixes

### 1. TCP keepalives (both ends)

**libpq (client):**

```text
keepalives=1
keepalives_idle=30
keepalives_interval=10
keepalives_count=3
```

**Postgres server (`postgresql.conf`):**

```text
tcp_keepalives_idle = 30
tcp_keepalives_interval = 10
tcp_keepalives_count = 3
```

Keepalives keep the NAT/firewall state alive and detect dead peers.

### 2. `tcp_user_timeout` (Linux)

```text
tcp_user_timeout=30000   # milliseconds
```

Aborts a connection if transmitted data is not ACKed within the timeout. Useful when the peer silently disappears.

### 3. Application-level health checks

- Validate pooled connections before use (`SELECT 1`).
- Recycle idle connections older than the NAT timeout.
- Use PgBouncer with `server_check_query` / `server_check_delay`.
- Retry idempotent operations with backoff.

### 4. `client_connection_check_interval` (Postgres 14+)

```text
client_connection_check_interval = 10s
```

Lets Postgres notice a dead client during a long query instead of continuing work nobody will read.

### 5. Network fixes

- **MSS clamping** on the router for the affected path.
- Allow **ICMP Fragmentation Needed** so PMTUD works.
- Increase **NAT/firewall idle timeouts** above your keepalive interval.
- Fix **asymmetric routing** (same path in both directions).
- Scale **NAT gateways** or use multiple egress IPs.
- Replace faulty device firmware / open a TAC case if the router is dropping valid traffic.

### 6. Pool sizing and timeouts

- Set `connect_timeout` on the client.
- Set `statement_timeout` and `idle_in_transaction_session_timeout` on the server.
- Don't hold idle transactions open across the NAT timeout.

---

## 5. Failure sequence

```mermaid
sequenceDiagram
    participant A as App
    participant R as Router / NAT
    participant P as Postgres
    A->>P: connect + query (works)
    P-->>A: result
    Note over A,P: Connection idle for 10 minutes
    R->>R: NAT state expires (silent)
    A->>R: next query (new packet on old flow)
    R--xP: dropped — no state
    Note over A: waits... retransmits... timeout / EOF
    A->>P: reconnect (new flow)
    P-->>A: works again
```

In this scenario a restart replaces old connections. It also clears the pool and other application state, so a successful restart alone proves very little.

---

## 6. Prevention checklist

- [ ] Keepalives enabled on app **and** database.
- [ ] Pool health checks before handing out a connection.
- [ ] NAT/firewall timeout documented and longer than keepalive interval.
- [ ] PMTUD verified on every network path (especially VPN/MPLS).
- [ ] MSS clamping configured where needed.
- [ ] Retries with backoff for transient connection errors.
- [ ] Alerts on `pg_stat_activity` connection churn and app-level connection errors.
- [ ] Packet captures retained for postmortems.
- [ ] Network changes go through the same review as code changes.

---

## 7. Further reading

- PostgreSQL: libpq connection parameters (keepalives) — <https://www.postgresql.org/docs/current/libpq-connect.html>
- PostgreSQL: connection settings — <https://www.postgresql.org/docs/current/runtime-config-connection.html>
- PostgreSQL 14: `client_connection_check_interval` — <https://www.postgresql.org/docs/current/runtime-config-connection.html#GUC-CLIENT-CONNECTION-CHECK-INTERVAL>
- Cloudflare: Path MTU discovery in practice — <https://blog.cloudflare.com/path-mtu-discovery-in-practice/>
- tcpdump primer — <https://danielmiessler.com/study/tcpdump/>
- Wireshark — <https://www.wireshark.org/>
- PgBouncer — <https://www.pgbouncer.org/>
- RFC 9293: TCP — <https://www.rfc-editor.org/rfc/rfc9293>
