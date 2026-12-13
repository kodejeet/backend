# Course Notes (Introduction)

**My prediction** — I type `curl http://127.0.0.1:8080/hello` in lab 01. Which of DNS, TCP, TLS, HTTP, Express and Postgres actually has work to do here?

<details><summary>Check my reasoning</summary>

I supplied a numeric address. The client opens a TCP connection on loopback and sends an HTTP/1.1 request. The little Node server reads the bytes and builds the reply itself. No hostname lookup is needed for that address, and this path uses neither TLS nor a framework nor a database.

</details>

I open [the raw server](../code/01-request-journey/raw-tcp-server.js) and underline the first line where `/hello` has meaning. Then I switch to [the router](../code/02-http-routing/server.js). Where does my code first see a request that's already parsed?

---

## 1. The big idea

Backend engineering is not "learning a framework". It is understanding **what happens between a client and your code**:

1. A request is **serialized** by the client.
2. It travels over a **protocol stack**.
3. The OS **accepts a connection** and hands bytes to your process.
4. Your **execution model** (process, thread, event loop) reads, parses, and handles it.
5. A **proxy or load balancer** may sit in front of all of it.

The course is organized around exactly those layers.

```mermaid
flowchart TD
    A["1. Communication patterns<br/>request/response, push, polling, pub/sub"] --> B["2. Protocols<br/>IP, UDP, TCP, TLS, HTTP/1.1, HTTP/2, HTTP/3, WebSocket, gRPC, WebRTC"]
    B --> C["3. Execution patterns<br/>processes, threads, accept/read loops, event loops"]
    C --> D["4. Edge<br/>proxies, L4/L7 load balancers, WebSocket proxying"]
    D --> E["Production backend"]
```

---

## 2. Why protocols confuse people

Most confusion comes from mixing **layers**. HTTP is not "the network". TCP is not "the web server". TLS is not "HTTPS".

| Thing | Layer | Job |
|---|---|---|
| Ethernet / Wi-Fi | Link | Move frames on the local link |
| IP | Network | Route packets between hosts |
| TCP / UDP / QUIC | Transport | Deliver bytes/datagrams between processes |
| TLS | Between transport and app | Encrypt + authenticate the channel |
| HTTP/1.1, HTTP/2, HTTP/3 | Application | Define request/response semantics |
| WebSocket, gRPC, WebRTC | Application | Higher-level communication styles |

```mermaid
flowchart TB
    subgraph App["Application data"]
        H["HTTP request / WebSocket frame / gRPC message"]
    end
    subgraph TLS["TLS record"]
        T["Encrypted application bytes"]
    end
    subgraph TCP["TCP segment"]
        S["Source port · Destination port · Seq/Ack · Flags"]
    end
    subgraph IP["IP packet"]
        P["Source IP · Destination IP · TTL · Protocol"]
    end
    subgraph Link["Link frame"]
        F["MAC addresses · EtherType · FCS"]
    end
    H --> T --> S --> P --> F
```

I can read the IP protocol field to identify the next protocol without parsing a book ID. TCP carries an ordered stream. My HTTP parser works out where the headers end and the application decides what `/api/books/1` means.

---

## 3. The three questions to ask about any backend

1. **How do the client and server talk?** → communication pattern
2. **What language do they speak, and what guarantees does it give?** → protocol
3. **How does the server execute the work?** → execution model

Every lecture in the course fits one of these.

| Question | Course section |
|---|---|
| How do services communicate? | Backend Communication Design Patterns |
| What are the wire formats and guarantees? | Protocols |
| How do HTTPS variants differ? | Many ways to HTTPS |
| How does the backend accept and process work? | Backend Execution Patterns |
| How does traffic reach the backend? | Proxying and Load Balancing |

---

## 4. How to study this course

- **Don't memorize RFCs.** Learn the *problem each protocol solves* and its trade-offs.
- **Draw the packet.** For every lecture, sketch the headers and the handshake.
- **Reproduce the demos.** The source code is at <https://github.com/hnasr/backend-course-code>.
- **Break things on purpose.** Kill a connection mid-request, expire a certificate, fill an accept queue, exhaust ports.
- **Measure.** Use `curl -w`, `openssl s_client -time`, `tcpdump`, `ss -ti`, `strace`.

### A 6-week pace

| Week | Focus |
|---|---|
| 1 | Communication patterns (request/response, push, polling, pub/sub) |
| 2 | IP, UDP, TCP |
| 3 | TLS + the "many ways to HTTPS" section |
| 4 | HTTP/1.1, HTTP/2, HTTP/3, WebSocket, gRPC, WebRTC |
| 5 | Execution patterns (process/thread, accept/read, idempotency, Nagle) |
| 6 | Proxies, load balancers, bonus topics, design exercise |

---

## 5. Lab setup

```bash
# HTTP/TLS inspection
sudo apt install -y curl openssl dnsutils tcpdump wireshark jq

# Kernel/socket inspection
sudo apt install -y iproute2 net-tools procps strace lsof

# Local stack
docker run -d --name pg -e POSTGRES_PASSWORD=pass -p 5432:5432 postgres:16
docker run -d --name rabbit -p 5672:5672 -p 15672:15672 rabbitmq:3-management
```

Useful one-liners:

```bash
curl -v --http1.1 https://example.com
curl -v --http2   https://example.com
openssl s_client -connect example.com:443 -servername example.com -alpn h2
ss -lntp
ss -tan state established
sudo tcpdump -i any -nn 'tcp port 443'
```

---

## 6. The missing-lecture notes

This local copy is missing 14 lectures. Start with the master index:

→ [Notes index](README.md)

Highlights:

- [HTTPS, TLS, Keys and Certificates](02-https-tls-keys-certificates.md) — the biggest gap
- [WebSocket Proxying](04-websocket-proxying.md)
- [The Journey of a Request to the Backend](07-request-journey-syscalls.md)
- [HTTP Graceful Connection Shutdown](14-http-graceful-shutdown.md)

---

## 7. Further reading

- High Performance Browser Networking — <https://hpbn.co/>
- Beej's Guide to Network Programming — <https://beej.us/guide/bgnet/>
- Operating Systems: Three Easy Pieces — <https://pages.cs.wisc.edu/~remzi/OSTEP/>
- MDN HTTP overview — <https://developer.mozilla.org/en-US/docs/Web/HTTP/Overview>
- Cloudflare Learning Center — <https://www.cloudflare.com/learning/>
- Julia Evans' networking zines — <https://wizardzines.com/>
- RFC index — <https://www.rfc-editor.org/>
