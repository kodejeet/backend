# WebSocket Proxying

**My prediction** — My browser got `101` through a proxy. The first message never came back. What did I prove, and which two connections do I draw?

<details><summary>Check my reasoning</summary>

I saw the HTTP switch on the browser side. I draw browser ↔ proxy and proxy ↔ origin. Now bytes have to move in both directions. I want an echo after the switch. A successful handshake alone can't tell me whether the return path works or idle sockets stay open.

</details>

I compare [a direct text echo](../code/06-websocket/README.md) with [the proxy test](../capstones/02-reverse-proxy/test/proxy.test.js). I find the first assertion after the upgrade. Does that exercise a browser's whole WebSocket implementation or only the tunnel?

---

## 1. Why WebSockets need special treatment

A WebSocket starts life as an **HTTP/1.1 request** and then asks the server to **upgrade** the connection:

```http
GET /chat HTTP/1.1
Host: example.com
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==
Sec-WebSocket-Version: 13
```

The server agrees:

```http
HTTP/1.1 101 Switching Protocols
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=
```

After `101`, the connection is **no longer HTTP**. It is a long-lived, bidirectional, framed TCP stream. A proxy that only understands request/response will break it.

```mermaid
sequenceDiagram
    participant C as Client
    participant P as Proxy
    participant B as Backend
    C->>P: GET /chat (Upgrade: websocket, Sec-WebSocket-Key)
    P->>B: GET /chat (Upgrade headers forwarded)
    B-->>P: 101 Switching Protocols (Sec-WebSocket-Accept)
    P-->>C: 101 Switching Protocols
    Note over C,B: From here on: WebSocket frames, not HTTP
    C->>P: Text frame "hello"
    P->>B: Text frame "hello"
    B-->>P: Text frame "hi"
    P-->>C: Text frame "hi"
```

### The accept key

```text
Sec-WebSocket-Accept = base64( SHA1( Sec-WebSocket-Key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11" ) )
```

This proves the server understood the WebSocket handshake, not just a generic HTTP request.

---

## 2. Frames, briefly

| Field | Meaning |
|---|---|
| **FIN** | Last fragment of a message |
| **Opcode** | `0x0` continuation, `0x1` text, `0x2` binary, `0x8` close, `0x9` ping, `0xA` pong |
| **Mask** | Client→server frames **must** be masked |
| **Payload length** | 7 bits, extended to 16 or 64 bits |
| **Masking key** | 4 bytes, XORed with payload |

Control frames (ping/pong/close) can be interleaved with data frames and must be handled by the proxy if it terminates the connection.

---

## 3. Layer 4 vs Layer 7 proxying

```mermaid
flowchart LR
    subgraph L4["L4 proxy (TCP mode)"]
        C1["Client"] --> P1["Proxy<br/>copies bytes"] --> B1["Backend"]
        N1["Cannot see HTTP path or headers<br/>TLS stays end-to-end"]
    end
    subgraph L7["L7 proxy (HTTP mode)"]
        C2["Client"] --> P2["Proxy<br/>parses HTTP Upgrade"] --> B2["Backend"]
        N2["Can route by path/host, auth, rate-limit<br/>Usually terminates TLS"]
    end
```

| | Layer 4 | Layer 7 |
|---|---|---|
| Sees | TCP/IP packets | HTTP request + headers |
| Upgrade handling | Just tunnels bytes; works automatically | Must explicitly forward `Upgrade` / `Connection` |
| Routing | By IP/port | By host, path, header, cookie |
| TLS | Pass-through (end-to-end) | Usually terminated at the proxy |
| Inspection | None | Auth, WAF, rate limiting, metrics |
| Sticky sessions | By connection (natural) | Needs cookie/hash if multiple backends |
| Performance | Lower overhead | More CPU, more features |

**L4 is simplest** if you only need to forward traffic. **L7 is needed** if you want path routing, auth, per-route limits, or observability.

---

## 4. nginx (L7)

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl http2;
    server_name example.com;

    location /ws/ {
        proxy_pass http://backend_ws;
        proxy_http_version 1.1;

        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

        # Long-lived connections
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;

        # Don't buffer WebSocket frames
        proxy_buffering off;
    }
}

upstream backend_ws {
    server 10.0.0.10:8080;
    server 10.0.0.11:8080;
    keepalive 32;
}
```

### Why each line matters

| Directive | Why |
|---|---|
| `proxy_http_version 1.1` | WebSocket Upgrade requires HTTP/1.1 |
| `Upgrade` / `Connection` headers | Without them nginx strips the upgrade and the backend returns 400/426 |
| `proxy_read_timeout` | Default 60s kills idle sockets; must exceed your ping interval |
| `proxy_buffering off` | Buffering delays frames and can break real-time behavior |
| `keepalive` | Reuses upstream connections, reduces handshake cost |

---

## 5. HAProxy (L7)

```haproxy
frontend fe_https
    bind *:443 ssl crt /etc/ssl/example.pem
    default_backend be_ws

backend be_ws
    balance leastconn
    option http-server-close
    timeout server 1h
    timeout tunnel 1h
    server ws1 10.0.0.10:8080 check
    server ws2 10.0.0.11:8080 check
```

`timeout tunnel` is the key setting for long-lived upgraded connections.

## 6. Envoy (L7)

```yaml
route_config:
  virtual_hosts:
    - name: ws
      domains: ["example.com"]
      routes:
        - match:
            prefix: "/ws"
          route:
            cluster: ws_cluster
            upgrade_configs:
              - upgrade_type: websocket

clusters:
  - name: ws_cluster
    connect_timeout: 5s
    type: STRICT_DNS
    load_assignment:
      cluster_name: ws_cluster
      endpoints:
        - lb_endpoints:
            - endpoint:
                address:
                  socket_address:
                    address: 10.0.0.10
                    port_value: 8080
```

Envoy's `upgrade_configs` is what makes it forward the `Upgrade` handshake instead of treating it as a normal HTTP request.

---

## 7. Production concerns

### Timeouts

Every hop has an idle timeout: load balancer, proxy, kernel, and application. The **smallest** one wins.

```text
client ping interval < proxy read timeout < LB idle timeout < kernel keepalive
```

If your app pings every 30s but the LB drops idle connections at 60s, you're fine. If the LB drops at 20s, clients reconnect constantly.

### Sticky sessions

WebSocket connections are stateful. If a client reconnects and lands on a different backend, it loses its session unless state is externalized.

Options:
- cookie-based sticky sessions at the L7 proxy
- consistent hashing on a client ID
- externalize state to Redis/Postgres
- broadcast via pub/sub (Redis, NATS, RabbitMQ)

### Reconnect storms

When a backend restarts, thousands of clients reconnect at once. Add **jitter** to reconnect backoff and use a load balancer that can absorb the burst.

### Fan-out

A chat room with 10k members needs a pub/sub layer; a single backend holding all sockets won't scale horizontally without it.

```mermaid
flowchart LR
    C1["Clients"] --> LB["L7 LB"]
    LB --> W1["WS server 1"]
    LB --> W2["WS server 2"]
    W1 <--> R["Redis / NATS pub-sub"]
    W2 <--> R
```

### Compression and buffering

Per-message compression (`permessage-deflate`) saves bandwidth but costs CPU and can create a compression side-channel. Disable buffering in the proxy so frames flow immediately.

---

## 8. HTTP/2 and HTTP/3

Classic WebSockets require HTTP/1.1. Newer options:

- **RFC 8441** — Bootstrapping WebSockets with HTTP/2 using the `CONNECT` method and `:protocol = websocket`.
- **WebTransport** — bidirectional streams and datagrams over HTTP/3/QUIC.

```mermaid
flowchart LR
    A["WebSocket over HTTP/1.1<br/>Upgrade: websocket"] --> B["WebSocket over HTTP/2<br/>CONNECT + :protocol"]
    B --> C["WebTransport over HTTP/3<br/>QUIC streams + datagrams"]
```

Support is uneven; most production deployments still use HTTP/1.1 Upgrade.

---

## 9. Common failure modes

| Symptom | Cause | Fix |
|---|---|---|
| `400 Bad Request` at upgrade | Proxy stripped `Upgrade` / `Connection` | Forward both headers |
| `426 Upgrade Required` | Client used HTTP/1.0 or wrong headers | Use HTTP/1.1 + correct headers |
| Connection closes after ~60s | Proxy idle timeout | Raise `proxy_read_timeout` / `timeout tunnel` |
| Frames arrive in bursts | Proxy buffering | `proxy_buffering off` |
| Works direct, fails via LB | LB is L7 and doesn't support upgrade | Enable upgrade config or use L4 |
| Client IP is the proxy IP | No `X-Forwarded-For` / PROXY protocol | Add forwarding headers or PROXY protocol |
| Reconnect loop after deploy | Sticky sessions lost | Externalize state or enable stickiness |
| TLS errors at backend | Proxy terminates TLS but backend expects TLS | Match the scheme (`ws://` vs `wss://`) |
| 502 immediately after 101 | Backend crashed / upstream timeout | Check upstream health and timeouts |

---

## 10. Testing tools

```bash
# CLI client
npm install -g wscat
wscat -c wss://example.com/ws

# Or websocat
websocat wss://example.com/ws

# Inspect the handshake with curl
curl -i -N \
  -H "Connection: Upgrade" \
  -H "Upgrade: websocket" \
  -H "Sec-WebSocket-Version: 13" \
  -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" \
  https://example.com/ws
```

`curl` will show the `101` response and then hang — that's expected, because the connection is now a WebSocket.

---

## 11. Further reading

- RFC 6455 — The WebSocket Protocol: <https://www.rfc-editor.org/rfc/rfc6455>
- RFC 8441 — WebSocket over HTTP/2: <https://www.rfc-editor.org/rfc/rfc8441>
- MDN WebSockets API: <https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API>
- NGINX WebSocket proxying: <https://nginx.org/en/docs/http/websocket.html>
- Envoy: `upgrade_configs` (WebSocket upgrades) — <https://www.envoyproxy.io/docs/envoy/latest/api-v3/config/route/v3/route_components.proto#envoy-v3-api-field-config-route-v3-routeaction-upgrade-configs>
- HAProxy WebSocket load balancing: <https://www.haproxy.com/blog/websockets-load-balancing-with-haproxy>
- Cloudflare: What are WebSockets? — <https://www.cloudflare.com/learning/performance/what-are-websockets/>
- websocat: <https://github.com/vi/websocat>
- wscat: <https://github.com/websockets/wscat>
