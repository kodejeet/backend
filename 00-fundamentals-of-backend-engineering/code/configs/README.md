# Proxy and load-balancer configs

These are reference snippets for the proxying section of the course. They are intentionally small; production configs need TLS automation, observability, timeouts tuned to your traffic, and health checks.

| File | What it shows |
|---|---|
| [`nginx-websocket.conf`](nginx-websocket.conf) | WebSocket upgrade headers, long timeouts, no buffering |
| [`nginx-tls.conf`](nginx-tls.conf) | TLS termination, HTTP/2, HSTS, OCSP stapling, SSE-friendly proxying |
| [`haproxy.cfg`](haproxy.cfg) | TLS frontend, health checks, sticky WebSocket backend |
| [`envoy.yaml`](envoy.yaml) | TLS listener, HTTP router, WebSocket `upgrade_configs` |

## L4 vs L7

- **L4 (TCP) load balancer:** routes by IP/port, does not understand HTTP. It can preserve client IP with PROXY protocol, but cannot inspect paths/headers.
- **L7 (HTTP) load balancer:** parses requests, can route by path/host/header, terminate TLS, retry, compress, and apply per-route timeouts. It must understand `Upgrade` for WebSockets and must not buffer streaming responses.

## WebSocket checklist

- [ ] Forward `Upgrade` and `Connection` headers.
- [ ] Use HTTP/1.1 to the upstream (not HTTP/2 end-to-end unless the upstream supports it).
- [ ] Set read/send timeouts longer than the idle period.
- [ ] Disable response buffering.
- [ ] Decide on sticky sessions or a shared pub/sub backbone.
- [ ] Heartbeat from the server so dead connections are detected.

## TLS checklist

- [ ] Redirect port 80 to 443.
- [ ] TLS 1.2 + 1.3 only; modern ciphers.
- [ ] HSTS after verifying all subdomains.
- [ ] Automated certificate renewal.
- [ ] OCSP stapling (optional).
- [ ] Forward `X-Forwarded-Proto` so the app knows the original scheme.

## Streaming checklist (SSE / long polling)

- [ ] `proxy_buffering off` (nginx) or equivalent.
- [ ] `proxy_read_timeout` longer than the hold period.
- [ ] Disable gzip for `text/event-stream`.
- [ ] Send heartbeat comments to keep middleboxes alive.
- [ ] Handle client disconnects and clean up server-side waiters.

## Try it locally

1. Start the WebSocket lab (`npm run websocket` on `:8081`).
2. Put nginx in front using `nginx-websocket.conf` (change `proxy_pass` if needed).
3. Connect through nginx and watch the `101` response.
4. Remove `proxy_set_header Upgrade` and observe the handshake fail.

For TLS locally, generate a certificate with `03-https-tls/generate-cert.sh` and point nginx at it.

## Further reading

- [nginx — WebSocket proxying](https://nginx.org/en/docs/http/websocket.html)
- [HAProxy — WebSocket](https://www.haproxy.com/blog/websockets-load-balancing-with-haproxy)
- [Envoy — WebSocket upgrades](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/http/upgrades)
- Matching note: [WebSocket proxying](../../notes/04-websocket-proxying.md)
