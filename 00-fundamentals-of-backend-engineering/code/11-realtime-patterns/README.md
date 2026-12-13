# 11 — Realtime patterns: polling, long polling, SSE, WebSocket

**My prediction** — I see `id: 2` in one SSE frame but `eventId: 1` in its JSON. Did I miss a tick on the network?

<details><summary>Check my reasoning</summary>

Both values came in the same frame. In the old lab the argument object captured the previous ID before send incremented it. Now send assigns the number once and uses it in both places. A gap between different frames is a separate question because the counter is shared.

</details>

I sketch the call order for `send("tick", { eventId })` and compare it with [the current sender](sse/server.js). I open two streams and check agreement within each frame even if the sequence in one tab jumps.

## Concept

"Realtime" is a spectrum. Pick the simplest mechanism that meets the latency and direction requirements.

| Pattern | Direction | Latency | Connection cost | Complexity |
|---|---|---|---|---|
| Short polling | client → server, repeatedly | up to interval | low per request, many wasted | low |
| Long polling | client → server, held open | near-immediate | one held connection per client | medium |
| SSE | server → client | immediate | one held HTTP response per client | low/medium |
| WebSocket | bidirectional | immediate | one upgraded TCP connection | high |
| gRPC streaming | bidirectional | immediate | HTTP/2 stream | high |
| Message queue + push | server → worker/client | near-immediate | broker + connections | high |

### Short polling

The client asks every N seconds. Simple and stateless, but most responses are "nothing new". A change just after a poll can wait nearly N seconds before the next poll, plus network and processing time. Good for dashboards that can be 30–60s stale.

### Long polling

The client sends a request; the server holds it until data is available or a timeout. Latency is low, but each client consumes a connection, and proxies/load balancers may time out. The client sends a new request after every response. It may reuse the connection.

### SSE

A single HTTP response with `Content-Type: text/event-stream` pushes `event:`/`data:` frames. It is one-way (server → client), works through most proxies (with buffering disabled), and `EventSource` reconnects automatically. Good for notifications, feeds, logs, progress.

### WebSocket

Full-duplex after an HTTP upgrade. Best for chat, collaborative editing, multiplayer, and high-frequency bidirectional messages. Requires upgrade-aware proxies, heartbeats, and a fan-out strategy across instances.

## Run the labs

I start each server in its own terminal. The polling servers keep independent version counters. Restarting one resets its counter.

```bash
cd 00-fundamentals-of-backend-engineering/code

npm run polling:short   # http://localhost:8082
npm run polling:long    # http://localhost:8083
npm run sse             # http://localhost:8084
npm run websocket       # http://localhost:8081 (lab 06)
```

Open each page and watch DevTools → Network. For the long-polling lab, look at a request that stays pending for up to 25s. For SSE, click the `events` request and inspect the stream.

## What to observe

- **Short polling:** a request every 2s; most return the same version.
- **Long polling:** a request stays pending; when the version changes, it resolves and the client immediately opens the next one. The "last wait" shows ~5s or ~25s (timeout).
- **SSE:** one request stays open; messages arrive every second; the browser reconnects if you restart the server.
- **WebSocket:** after `101`, frames flow both ways; no repeated HTTP requests.

## I watch two live messages

```bash
curl -N http://127.0.0.1:8084/events
```

I stop with Ctrl+C after a tick. I match `id` to `eventId` in the same event. If I open a second tab the shared sequence can skip numbers in my first tab because each send takes an ID. This demo stores no replay history. Reconnecting alone cannot recover an event.

## Proxy and infrastructure notes

- **Timeouts:** long polling and SSE need read timeouts longer than the hold period. nginx defaults to 60s; set `proxy_read_timeout` deliberately.
- **Buffering:** nginx buffers proxied responses by default. For SSE, set `proxy_buffering off;` or send `X-Accel-Buffering: no`.
- **Compression:** gzip can buffer SSE; disable compression for `text/event-stream`.
- **HTTP/2:** multiplexing helps SSE/long polling, but browsers limit connections per origin under HTTP/1.1.
- **Scaling:** each held connection consumes an fd and memory. For 100k clients, use an event-driven server and a pub/sub backbone (Redis, NATS, Kafka) to fan out between instances.
- **Reconnect:** always use exponential backoff with jitter; thundering herds are real.
- **Idempotency:** a reconnect may replay an event; include an event ID and make handlers idempotent.

## Decision guide

- Need a value refreshed every minute? **Short polling**.
- Need server push but only one-way, and want plain HTTP? **SSE**.
- Need low-latency one-way with strict proxy control? **Long polling** (but SSE is usually simpler).
- Need bidirectional, high-frequency, binary? **WebSocket**.
- Need typed streaming between services? **gRPC streaming**.
- Need durable delivery and decoupling? **Message queue + workers**.

## Questions

1. Why does long polling use fewer requests than short polling but more connections?
2. What makes SSE easier to operate than WebSocket?
3. Why can nginx buffering break SSE?
4. How do you broadcast an event to clients connected to different server instances?
5. When is polling actually the right choice?

## Going further

- Matching notes: [Course notes](../../notes/01-course-notes.md), [WebSocket proxying](../../notes/04-websocket-proxying.md)
- [MDN — Server-sent events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events)
- [HTML spec — EventSource](https://html.spec.whatwg.org/multipage/server-sent-events.html)
- [RFC 6455 — WebSocket](https://www.rfc-editor.org/rfc/rfc6455)
- [nginx — `proxy_buffering`](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_buffering)
