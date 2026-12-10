# The Journey of a Request to the Backend

> Companion note for the missing **The Journey of a Request to the Backend** lecture (4:51).
> This is the short overview. For the full walkthrough with syscalls, kernel queues, and packet-level detail, read [53 - The Journey of a Request to the Backend (Video)](07-request-journey-syscalls.md).

---

## 1. The one-diagram answer

```mermaid
flowchart TD
    U["User clicks / fetches a URL"] --> B["Browser / client"]
    B --> C{"Cache fresh?"}
    C -- Yes --> R0["Render from cache"]
    C -- No --> D["DNS: name → IP"]
    D --> E["Transport: TCP handshake or QUIC"]
    E --> F["TLS: authenticate + encrypt"]
    F --> G["HTTP request"]
    G --> H["Network: Wi-Fi → ISP → internet"]
    H --> I["Edge: CDN / load balancer / reverse proxy"]
    I --> J["Server NIC → kernel"]
    J --> K["Accept queue → backend process"]
    K --> L["TLS decrypt → HTTP parse → route"]
    L --> M["Application logic"]
    M --> N["DB / cache / downstream services"]
    N --> M
    M --> O["Serialize response"]
    O --> I
    I --> B
    B --> U
```

---

## 2. The layers, in order

| Step | What happens | Typical tools |
|---|---|---|
| **URL parse** | Scheme, host, port, path, query | browser devtools |
| **DNS** | Resolve hostname to A/AAAA records | `dig`, `nslookup` |
| **Transport** | TCP 3-way handshake, or QUIC handshake over UDP | `ss`, `tcpdump` |
| **TLS** | Certificate validation, key exchange, encryption | `openssl s_client` |
| **HTTP** | Request line, headers, body; HTTP/1.1, /2, or /3 | `curl -v`, devtools |
| **Network** | Routing, NAT, MTU, congestion control | `mtr`, `traceroute` |
| **Server kernel** | NIC → SYN queue → accept queue → socket | `ss -lnt`, `nstat` |
| **Backend** | `accept()`, read, decrypt, parse, route, execute | `strace`, app logs |
| **Data** | Queries, cache hits, downstream RPCs | `EXPLAIN`, traces |
| **Response** | Serialize, write, ACK, keep-alive | `curl -w`, `tcpdump` |

---

## 3. What "the backend" actually sees

The backend does **not** see "an HTTP request". It sees:

1. A file descriptor returned by `accept()`.
2. A stream of bytes in a socket receive buffer.
3. TLS records it must decrypt.
4. An HTTP message it must parse.
5. A route and handler it must execute.

```mermaid
flowchart LR
    N["NIC"] --> K["Kernel<br/>TCP/IP stack"]
    K --> Q["Accept queue"]
    Q --> A["accept() → fd"]
    A --> R["read() / recv()"]
    R --> T["TLS decrypt"]
    T --> H["HTTP parse"]
    H --> APP["Handler"]
```

This is why "the request is slow" is not a useful diagnosis. The latency could be in DNS, TCP, TLS, the accept queue, the event loop, the handler, the database, or the response path.

---

## 4. Latency budget

A useful exercise: assign a budget to every hop.

| Hop | Example budget |
|---|---|
| DNS (cached) | 0–1 ms |
| TCP handshake (same region) | 1–5 ms |
| TLS 1.3 handshake | 1–2 RTT |
| Load balancer | 1–5 ms |
| Backend queue + handler | 10–100 ms |
| Database query | 1–50 ms |
| Serialization + network | 1–20 ms |

If your p95 is 800 ms and the handler only takes 30 ms, the budget tells you where to look next.

---

## 5. Observe it yourself

```bash
# DNS
dig +trace example.com

# Full request timing
curl -o /dev/null -s -w \
  'dns:%{time_namelookup} connect:%{time_connect} tls:%{time_appconnect} ttfb:%{time_starttransfer} total:%{time_total}\n' \
  https://example.com

# TLS handshake
openssl s_client -connect example.com:443 -servername example.com -alpn h2

# Sockets on the server
ss -lntp
ss -tan state established

# Packets
sudo tcpdump -i any -nn 'host example.com and tcp port 443'
```

---

## 6. Further reading

- Detailed companion: [53 - The Journey of a Request to the Backend (Video)](07-request-journey-syscalls.md)
- High Performance Browser Networking: <https://hpbn.co/>
- MDN: How the web works — <https://developer.mozilla.org/en-US/docs/Learn/Getting_started_with_the_web/How_the_Web_works>
- Cloudflare Learning Center: <https://www.cloudflare.com/learning/>
- Julia Evans: networking zines — <https://wizardzines.com/>
- "What happens when you type a URL into your browser?" — <https://github.com/alex/what-happens-when>
