# The Journey of a Request to the Backend (Video)

> Companion note for the missing **The Journey of a Request to the Backend (Video)** lecture (12:20).
> Full walkthrough: browser → DNS → TCP/QUIC → TLS → HTTP → kernel → backend → database → response.

---

## 1. End-to-end sequence

```mermaid
sequenceDiagram
    participant C as Client
    participant DNS as DNS resolver
    participant LB as Edge / load balancer
    participant K as Server kernel
    participant A as Backend app
    participant DB as DB / cache

    C->>DNS: A / AAAA for example.com?
    DNS-->>C: 203.0.113.10 (TTL cached)
    C->>LB: TCP SYN (ephemeral port → 443)
    LB-->>C: SYN-ACK
    C->>LB: ACK
    C->>LB: TLS ClientHello (SNI, ALPN, key_share)
    LB-->>C: ServerHello, Certificate, Finished
    C->>LB: Finished
    C->>LB: HTTP request
    LB->>K: forward connection / request
    K->>A: accept() returns fd
    A->>A: read → TLS decrypt → HTTP parse → route
    A->>DB: query / cache get
    DB-->>A: rows / value
    A-->>K: response bytes
    K-->>LB: TCP segments
    LB-->>C: HTTP response
    C->>C: parse, render, run JS
```

---

## 2. Step 0 — URL parse and local cache

Before any network traffic:

- Parse the URL: scheme, host, port, path, query, fragment.
- Check the **HTTP cache** (memory/disk), **service worker**, and **HSTS** list.
- If fresh, render from cache. No packets leave the machine.
- Otherwise, resolve the hostname.

---

## 3. Step 1 — DNS

The browser asks the OS stub resolver, which asks a recursive resolver (ISP, Cloudflare `1.1.1.1`, Google `8.8.8.8`).

```mermaid
sequenceDiagram
    participant C as Client
    participant R as Recursive resolver
    participant Root as Root server
    participant TLD as .com TLD
    participant Auth as Authoritative NS

    C->>R: example.com A?
    R->>Root: example.com?
    Root-->>R: ask .com
    R->>TLD: example.com?
    TLD-->>R: ask ns1.example.com
    R->>Auth: example.com?
    Auth-->>R: A 203.0.113.10, TTL 300
    R-->>C: 203.0.113.10
```

Key details:

- **A** record = IPv4, **AAAA** = IPv6, **CNAME** = alias, **MX/NS/TXT** for other purposes.
- **TTL** controls caching; low TTL means more queries but faster failover.
- The recursive resolver caches the answer, so the full chain usually runs only on a cache miss.
- DNS is UDP by default, TCP for large responses or zone transfers; DoH/DoT encrypt it.

```bash
dig example.com A
dig +trace example.com
dig @1.1.1.1 example.com
```

---

## 4. Step 2 — Transport: TCP or QUIC

### TCP (HTTP/1.1 and HTTP/2)

The client creates a socket and calls `connect()`:

```text
socket(AF_INET, SOCK_STREAM, 0)
connect(fd, 203.0.113.10:443)
```

The kernel picks an **ephemeral source port** and starts the three-way handshake:

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    C->>S: SYN (seq=x, MSS, window scale, SACK, timestamps)
    S-->>C: SYN-ACK (seq=y, ack=x+1)
    C->>S: ACK (ack=y+1)
    Note over C,S: Connection established — 1 RTT
```

TCP options negotiated here matter later:

| Option | Purpose |
|---|---|
| **MSS** | Maximum segment size — avoids IP fragmentation |
| **Window scale** | Allows receive windows > 64 KB |
| **SACK** | Selective acknowledgements for faster recovery |
| **Timestamps** | RTT measurement + PAWS protection |
| **Nagle** | Coalesces small writes (can add latency) |

### QUIC (HTTP/3)

QUIC runs over UDP and combines the transport + TLS handshake:

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    C->>S: Initial (QUIC + TLS ClientHello)
    S-->>C: Initial + Handshake (cert, keys)
    C->>S: Handshake complete
    Note over C,S: 1-RTT, or 0-RTT with a resumed PSK
```

QUIC gives you multiplexed streams without TCP head-of-line blocking, connection migration, and built-in encryption.

---

## 5. Step 3 — TLS

For HTTPS, the TLS handshake runs after TCP (or inside QUIC).

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    C->>S: ClientHello (SNI=example.com, ALPN=h2, key_share)
    S-->>C: ServerHello (key_share), EncryptedExtensions
    S-->>C: Certificate, CertificateVerify, Finished
    C->>C: Validate chain, hostname, expiry, usage
    C->>S: Finished
    Note over C,S: Application data encrypted with symmetric keys
```

What the client validates:

1. Chain to a trusted root.
2. Every signature.
3. Validity dates.
4. Hostname matches a SAN.
5. Key usage allows `serverAuth`.
6. Revocation (OCSP/CRL), if configured.

Then both sides derive traffic keys. From here on, HTTP bytes are encrypted.

See the full TLS note: [HTTPS, TLS, Keys and Certificates](02-https-tls-keys-certificates.md).

---

## 6. Step 4 — HTTP

The client serializes a request:

```http
GET /api/users/42 HTTP/1.1
Host: example.com
User-Agent: ...
Accept: application/json
Connection: keep-alive
```

| Version | Wire format | Key behavior |
|---|---|---|
| **HTTP/1.1** | Text | One request at a time per connection (pipelining is rarely used) |
| **HTTP/2** | Binary frames | Multiplexed streams over one TCP connection, HPACK headers |
| **HTTP/3** | Binary frames over QUIC | Multiplexed streams, QPACK, no TCP HOL blocking |

The server parses:

- request line / `:method`, `:path`, `:authority`
- headers
- body (`Content-Length`, chunked, or stream frames)

Then it routes to a handler based on host, path, method, and headers.

---

## 7. Step 5 — The network

Between client and server:

- **Routing** — each router decrements TTL and forwards the packet.
- **NAT** — home/office routers rewrite source IP/port; the mapping has a timeout.
- **MTU / MSS** — packets larger than the path MTU are fragmented or dropped (PMTUD blackholes are a classic outage).
- **Congestion control** — CUBIC/BBR adjusts the sending rate; loss triggers retransmits.
- **Load balancers** — may terminate TCP/TLS, then open a new connection to the backend.

```bash
mtr example.com
traceroute example.com
ping -M do -s 1472 example.com   # test MTU 1500
```

---

## 8. Step 6 — The server kernel

This is where most backend engineers lose the plot. The kernel does a lot before your code runs.

```mermaid
flowchart TD
    A["Packet arrives at NIC"] --> B["DMA into ring buffer"]
    B --> C["IRQ → softirq (NAPI poll)"]
    C --> D["ip_rcv → tcp_v4_rcv"]
    D --> E{"Is it a SYN?"}
    E -- Yes --> F["SYN queue<br/>tcp_max_syn_backlog"]
    F --> G["Send SYN-ACK"]
    G --> H["Client ACK → ESTABLISHED"]
    H --> I["Accept queue<br/>backlog / somaxconn"]
    E -- No --> J["Look up socket by 4-tuple"]
    J --> K["Append to socket receive buffer"]
    I --> L["accept() returns a new fd"]
    K --> M["read() / recv() / recvmsg()"]
    L --> M
    M --> N["Application"]
```

Key facts:

- The **listening socket** is separate from the **connected socket**. `accept()` returns a new file descriptor for each connection.
- The **SYN queue** holds half-open connections; the **accept queue** holds fully established connections waiting for `accept()`.
- If the accept queue is full, the kernel may drop the ACK or send RST (depending on `tcp_abort_on_overflow`).
- `somaxconn` caps the listen backlog; `tcp_max_syn_backlog` caps the SYN queue.
- SYN cookies let the kernel survive SYN floods without storing state.

```bash
ss -lnt
ss -tan state established
nstat -az | grep -i listen
sysctl net.core.somaxconn net.ipv4.tcp_max_syn_backlog
```

Full details: [How does the Kernel manage backend connections?](10-kernel-managed-connections.md).

---

## 9. Step 7 — The backend reads and parses

A typical event-driven server:

```text
epoll_wait() → fd readable
read(fd, buf, n) → TLS records
decrypt → HTTP bytes
parse request → route → handler
```

A thread-per-connection server does the same thing, but each connection owns a thread and blocks in `read()`.

The handler may:

- validate auth
- hit a cache (Redis)
- query a database (Postgres)
- call another service (gRPC/HTTP)
- enqueue a job

Each of these adds latency and a failure mode.

---

## 10. Step 8 — The response

The response travels back through the same layers:

```text
handler → serialize (JSON/protobuf) → write(fd) → TLS encrypt
→ TCP send buffer → congestion control → NIC → network
→ client kernel → browser parse → render
```

Important behaviors:

- **Keep-alive** — HTTP/1.1 reuses the TCP connection for multiple requests.
- **HTTP/2** — many streams share one connection; one lost TCP packet blocks all streams (TCP HOL).
- **HTTP/3** — lost packets only block their own stream.
- **Nagle + delayed ACK** — can add tens of milliseconds to small writes; `TCP_NODELAY` disables Nagle.
- **Backpressure** — if the client reads slowly, the server's send buffer fills and `write()` blocks (or returns `EAGAIN`).

---

## 11. Latency budget

| Stage | What to measure | Typical fix |
|---|---|---|
| DNS | `time_namelookup` | Cache, lower TTL, use a fast resolver |
| TCP | `time_connect` | Reuse connections, keep-alive, HTTP/2 |
| TLS | `time_appconnect` | TLS 1.3, session resumption, OCSP stapling |
| Request upload | `time_pretransfer` | Compress, reduce payload |
| Server processing | `time_starttransfer` | Profile the handler, DB, downstreams |
| Download | `time_total` | Compression, CDN, streaming |

```bash
curl -o /dev/null -s -w \
  'dns:%{time_namelookup} connect:%{time_connect} tls:%{time_appconnect} ttfb:%{time_starttransfer} total:%{time_total}\n' \
  https://example.com
```

---

## 12. Trace it yourself

```bash
# DNS
dig +trace example.com

# TCP/TLS/HTTP
curl -v --http2 https://example.com
openssl s_client -connect example.com:443 -servername example.com -alpn h2

# Sockets
ss -ti
ss -lntp

# Syscalls of a process
strace -f -e trace=network,read,write -p <pid>

# Packets
sudo tcpdump -i any -nn -s0 'tcp port 443'

# Kernel counters
nstat -az
netstat -s
```

---

## 13. Further reading

- High Performance Browser Networking: <https://hpbn.co/>
- "What happens when you type a URL into your browser?": <https://github.com/alex/what-happens-when>
- Cloudflare: SYN packet handling in the wild — <https://blog.cloudflare.com/syn-packet-handling-in-the-wild/>
- Linux `listen(2)` — backlog semantics — <https://man7.org/linux/man-pages/man2/listen.2.html>
- Linux kernel networking docs: <https://www.kernel.org/doc/html/latest/networking/>
- Beej's Guide to Network Programming: <https://beej.us/guide/bgnet/>
- Julia Evans: How the internet works — <https://wizardzines.com/>
- Brendan Gregg: Linux performance — <https://www.brendangregg.com/linuxperf.html>
