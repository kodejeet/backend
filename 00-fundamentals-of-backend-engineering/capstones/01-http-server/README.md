# Capstone 01 — HTTP/1.1 server from scratch

**My prediction** — My GET sends 87 bytes. A HEAD and a conditional GET with a matching ETag both send zero body bytes. Which lengths do I expect in this server's headers?

<details><summary>Check my reasoning</summary>

For this book I see 87 on GET and HEAD. On a 304 the server leaves Content-Length out. If it included the field it would need the length of the corresponding 200 representation. I check another response on the same socket so a stray body can't hide behind an apparently correct status.

</details>

From this directory I run `TARGETS=node node --test --test-name-pattern='HEAD|ETag' test/conformance.test.js`. I trace the raw bytes in [the test](test/conformance.test.js) and compare [the HTTP length rule](https://www.rfc-editor.org/rfc/rfc9110.html#section-8.6). I repeat with `npm test` for both languages.

A small HTTP/1.1 server implemented twice, with no web framework:

```
node/server.js   Node: net.Server + a hand-written parser
go/main.go       Go: net.Listen + bufio + goroutine per connection
```

Both expose the same API. The point is not the API — it is everything around it: parsing partial reads, framing responses, keep-alive, pipelining, limits, ETags, and graceful shutdown.

## API

| Method | Path | Response |
|---|---|---|
| `GET` | `/` | server metadata and route list |
| `GET` | `/health` | `{"ok":true,"uptimeSeconds":N}` |
| `GET` | `/api/books?limit=10&offset=0` | paginated book list |
| `GET` | `/api/books/:id` | one book or `404` |
| `GET` | `/api/echo?name=x` | method, path, query, headers |
| `GET` | `/api/slow?ms=800` | sleeps up to 5s, then returns |
| `HEAD` | any `GET` route | headers only, no body |
| anything else | any route | `405` + `Allow: GET, HEAD` |

I get `Date`, `Server`, `Connection` and `X-Request-Id`. HEAD describes the GET length. This server omits `Content-Length` on a 304. Successful `200` responses with a body include an `ETag`; send `If-None-Match` to get `304`.

## Run

Node:

```bash
cd node
PORT=8080 node server.js
```

Go:

```bash
cd go
PORT=8081 go run .
```

Then:

```bash
curl -i localhost:8080/health
curl -i 'localhost:8080/api/books?limit=2'
curl -i localhost:8080/api/books/1
curl -i -X POST localhost:8080/api/books
curl -i -H 'If-None-Match: "<etag>"' localhost:8080/api/books/1
```

## Test

From this folder:

```bash
npm test
```

This builds the Go binary and runs the raw-socket conformance suite against both servers:

- status codes, headers, JSON bodies,
- `HEAD` framing,
- ETag / `304`,
- keep-alive and pipelining,
- malformed requests,
- oversized headers,
- `405` and `404`,
- graceful shutdown with an in-flight `/api/slow` request.

You can run one runtime only:

```bash
npm run test:node
npm run test:go
```

## Benchmark

```bash
npm run bench
```

The runner builds Go, starts each server on a separate port, pins the server to one CPU (or four for the Go scaling run), and drives it with four pinned Node client processes running the zero-dependency load generator in `bench/loadgen.js`. Multiple clients matter: one Node process cannot saturate a four-core Go server, and would make the scaling result look backwards. Results are written to `bench/results.json`; the analysis lives in [`RESULTS.md`](RESULTS.md).

The harness raises `MAX_REQUESTS_PER_CONNECTION` for benchmark runs. Otherwise every connection stops at the default 1,000 requests and the benchmark measures that cap instead of throughput.

Manual run:

```bash
node bench/loadgen.js --port 8080 --connections 64 --duration 5
```

## What the server enforces

- Maximum header size: 16 KiB (`MAX_HEADER_BYTES`).
- Keep-alive idle timeout: 5s (`KEEP_ALIVE_TIMEOUT_MS`).
- Maximum requests per connection: 1000 (`MAX_REQUESTS_PER_CONNECTION`).
- Shutdown grace period: 5s (`SHUTDOWN_GRACE_MS`).
- Unsupported methods close the connection after the `405`, so a request body cannot desynchronise the next request.
- Request logging is off by default. Set `LOG_REQUESTS=1` when you want a structured line per request.

## What to notice

1. **Framing is the hard part.** A TCP read is not a request. `Content-Length`, `\r\n\r\n`, and keep-alive are the contract.
2. **Pipelining needs ordering.** Node parses both requests immediately but chains the async handlers per connection. Go reads and writes sequentially in one goroutine.
3. **Backpressure is implicit.** Writing to a slow client eventually fills the socket buffer; a production server adds write deadlines and bounded queues.
4. **Graceful shutdown is a state machine.** Stop accepting, stop keep-alive, let in-flight requests finish, then force-close after a deadline.
5. **Go gets parallelism for free, Node gets simplicity.** The benchmark shows the cost/benefit on this machine.

## Deliberate limits

- No TLS. That belongs behind a proxy or in a later capstone.
- No chunked request bodies, compression, or static files yet.
- No HTTP/2. HTTP/2 multiplexing is a different design; do not fake it.
- The in-memory book data never changes.
- No authentication; that is capstone 05.
- The parser accepts only `GET`/`HEAD`; other methods are rejected before body parsing.
- The Go server uses one goroutine per connection. A production server needs connection limits and timeouts at the listener level.

## Exercises

1. Add `POST /api/books` with a JSON body limit and `413` handling.
2. Add `Range` requests and `206 Partial Content` for a static file.
3. Add gzip with `Accept-Encoding` and `Vary: Accept-Encoding`.
4. Add a per-IP token bucket rate limiter.
5. Add `SO_REUSEPORT` and multiple accept loops in Go; measure the difference.
6. Replace Go's goroutine-per-connection with a bounded worker pool; measure tail latency under overload.
7. Add HTTP/1.0 and absolute-form request-target support.
8. Run the tests under `-race` (`go test -race` for a Go test port) and with Node's `--trace-warnings`.

## Matching course notes

- [Request journey — overview](../../notes/06-request-journey-overview.md)
- [Request journey — syscalls](../../notes/07-request-journey-syscalls.md)
- [HTTP graceful shutdown](../../notes/14-http-graceful-shutdown.md)
