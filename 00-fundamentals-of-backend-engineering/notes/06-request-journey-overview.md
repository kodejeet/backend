# The Journey of a Request to the Backend

**My prediction** — I call the same URL twice. My second call is faster. How do I tell whether the handler got faster or I just skipped connection setup?

<details><summary>Check my reasoning</summary>

I send both URLs in one curl invocation, watch for reuse in verbose output and compare the server's per-request durations with the client's totals. If the handler timings barely move but the second call reuses the socket, connection setup is one plausible contributor. I repeat before drawing a conclusion.

</details>

With [lab 02](../code/02-http-routing/README.md) running I try `curl -v http://127.0.0.1:8080/health http://127.0.0.1:8080/health`. I mark the two request IDs and count the connects. [Note 07](07-request-journey-syscalls.md) takes me underneath the handler.

---

## 1. The one-diagram answer

I draw the cold path for HTTPS over TCP with TLS ending at the proxy. This diagram assumes a separate plain HTTP connection from the proxy to the application. A proxy could also use TLS on that second connection.

```mermaid
flowchart TD
    B["Browser"] --> C{"Fresh local response?"}
    C -- Yes --> R["Use it"]
    C -- No --> D["Resolve hostname if needed"]
    D --> E["Connect to edge or reuse a connection"]
    E --> F["TLS with edge on a new connection"]
    F --> G["HTTP request"]
    E -->|already connected| G
    G --> H["Edge decrypts and parses HTTP"]
    H --> I["Proxy opens or reuses a backend connection"]
    I --> J["App parses request and runs handler"]
    J --> K["Optional database or cache call"]
    K --> L["App sends response to proxy"]
    J --> L
    L --> M["Edge sends encrypted response to browser"]
```

On a reused connection I skip setup. In [lab 03](../code/03-https-tls/README.md) I take the edge out of this drawing. Node itself terminates TLS. In [lab 01](../code/01-request-journey/README.md) there's no TLS at all.

---

## 2. The layers I can inspect

| Step | What happens | Typical tools |
|---|---|---|
| **URL parse** | Scheme, host, port, path, query | browser devtools |
| **DNS** | Resolve hostname to A/AAAA records | `dig`, `nslookup` |
| **Transport** | TCP 3-way handshake, or QUIC handshake over UDP | `ss`, `tcpdump` |
| **TLS** | Certificate validation, key exchange, encryption | `openssl s_client` |
| **HTTP** | HTTP/1.1 request line and headers, or framed HTTP/2 or HTTP/3 messages | `curl -v`, devtools |
| **Network** | Routing, NAT, MTU, congestion control | `mtr`, `traceroute` |
| **Server kernel** | For new TCP connections, handshake → accept queue → accepted socket | `ss -lnt`, `nstat` |
| **Backend** | `accept()`, read, decrypt, parse, route, execute | `strace`, app logs |
| **Data** | Queries, cache hits, downstream RPCs | `EXPLAIN`, traces |
| **Response** | Serialize, write, ACK, keep-alive | `curl -w`, `tcpdump` |

---

## 3. What "the backend" actually sees

I ask where I am standing. A handler built on `node:http` receives a parsed request. Underneath it, the runtime accepted a socket and read the bytes. If this process terminates TLS it decrypts the records before parsing HTTP. In the edge example above that decryption already happened upstream.

Here is the direct TLS version on a fresh TCP connection.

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

I line up timestamps for the same request. If handler time already includes the database wait, adding that query again double-counts it. Subtracting two p95s from separate reports also mixes requests. I trace one slow request first.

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

- Detailed companion: [07 — The request at syscall level](07-request-journey-syscalls.md)
- High Performance Browser Networking: <https://hpbn.co/>
- MDN: How the web works — <https://developer.mozilla.org/en-US/docs/Learn/Getting_started_with_the_web/How_the_Web_works>
- Cloudflare Learning Center: <https://www.cloudflare.com/learning/>
- Julia Evans: networking zines — <https://wizardzines.com/>
- "What happens when you type a URL into your browser?" — <https://github.com/alex/what-happens-when>
