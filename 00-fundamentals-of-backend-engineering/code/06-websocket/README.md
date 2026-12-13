# 06 — WebSocket: upgrade, frames, and proxying

**My prediction** — I open two tabs against one server. I type café in tab A. Which text comes back to A, and how does B know someone else sent it?

<details><summary>Check my reasoning</summary>

The server sends “echo: café” directly to A. The broadcast loop skips A and prefixes the message for B with the sender's ID in brackets. Both deliveries need a live socket. The server keeps its clients in memory.

</details>

I find the two sends in [server.js](server.js). I close B, watch the disconnect count, and send again. If A and B lived on two separate Node processes, what would connect those two sets of clients?

## Concept

WebSocket is a long-lived, full-duplex message channel that starts life as an HTTP/1.1 request:

```
GET /ws HTTP/1.1
Host: localhost:8081
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Key: <base64 random>
Sec-WebSocket-Version: 13
```

The server replies:

```
HTTP/1.1 101 Switching Protocols
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Accept: base64(sha1(key + GUID))
```

After the `101`, the same TCP connection carries WebSocket frames. Each frame has:

- `FIN` + opcode (text, binary, close, ping, pong),
- `MASK` + payload length (7 bits, 16-bit, or 64-bit),
- a 4-byte masking key (client → server only),
- payload bytes XORed with the mask.

The server **must not** mask frames it sends; the client **must** mask frames it sends. This lab implements all of that plus ping/pong heartbeats.

## Run it

```bash
cd 00-fundamentals-of-backend-engineering/code
npm run websocket
```

Open <http://localhost:8081>, open DevTools → Network → WS, and send a message. You should see:

- `101 Switching Protocols` in the handshake,
- text frames in both directions,
- an echo plus a broadcast to other tabs.

Open two tabs to see the broadcast.

## What to observe

- The `Sec-WebSocket-Accept` value changes per connection because the key is random.
- Client frames show `Masked: Yes`; server frames show `Masked: No`.
- The server sends a ping every 30 seconds. If a client still has no pong at the next check, the server destroys that raw socket.
- I watch for a close frame on an orderly close. An abrupt disconnect can leave me with only a socket close.
- The server rejects unmasked client frames with close code `1002`.

## Experiments

1. Connect with `websocat`:

   ```bash
   websocat ws://localhost:8081/ws
   ```

2. Send a large message (>125 bytes, then >64 KiB) and inspect the extended length fields.
3. Kill the server while the page is open; the client reconnects with exponential backoff.
4. Add a second server on another port and put nginx in front using [the config](../configs/nginx-websocket.conf).
5. Try a proxy without `proxy_set_header Upgrade`; the handshake fails with `400`.

## Proxying and scaling

A WebSocket is a single long-lived TCP connection, so:

- L7 proxies must forward `Upgrade`/`Connection`; otherwise the handshake is stripped.
- Timeouts must be longer than the idle period; otherwise the proxy closes the socket.
- Sticky sessions are needed if the connection state lives in one process.
- For fan-out across instances, use a pub/sub backbone (Redis, NATS, Kafka) so each instance can broadcast to its own clients.
- Backpressure matters: a slow client can make `socket.write()` return false. Production servers buffer and cap per-client queues.

## Questions

1. Why does WebSocket use HTTP for the handshake instead of a new port/protocol?
2. Why must client frames be masked?
3. What happens if a proxy strips the `Upgrade` header?
4. How do you broadcast a message to clients connected to different server instances?
5. Why is a heartbeat necessary even when TCP has keep-alive?

## Going further

- Matching note: [WebSocket proxying](../../notes/04-websocket-proxying.md)
- [RFC 6455 — The WebSocket Protocol](https://www.rfc-editor.org/rfc/rfc6455)
- [MDN — WebSocket API](https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API)
- [nginx — WebSocket proxying](https://nginx.org/en/docs/http/websocket.html)
- [websocat](https://github.com/vi/websocat)
