# 01 — The journey of a request (raw TCP)

**My prediction** — I replace `kode` with `café` in the greeting. The two names have the same JavaScript length. Which number on the wire changes?

<details><summary>Check my reasoning</summary>

I get four UTF-16 code units either way. In UTF-8 the é in this spelling takes two bytes, so café occupies five bytes. Each occurrence adds one byte compared with kode. Content-Length counts the bytes of the entire response body. I measure that body after serialization.

</details>

I try `node -p "['kode','café','🦊'].map(s => [s.length, Buffer.byteLength(s)])"`. Then I find where [my server](raw-tcp-server.js) measures the whole reply. Does the encoded request path belong in that number?

## Concept

Before Express, before HTTP parsing, a request is a sequence of bytes arriving on a TCP socket. The kernel completes the TCP handshake, places the connection in the accept queue, and your process calls `accept()`. Node wraps that accepted socket and emits `data` events.

In this lab the HTTP/1.1 request starts with text lines. I wait for the empty line marking the end of the headers. This tiny server handles one request and closes, and it has no body parser. For connection reuse I switch to [capstone 01](../../capstones/01-http-server/README.md).

```
GET /hello?name=kode HTTP/1.1\r\n
Host: localhost:8080\r\n
User-Agent: curl/8.x\r\n
Accept: */*\r\n
\r\n
```

The server parses the request line and headers, decides what to do, then writes a response with the same shape. That is the whole trick. Frameworks add routing, body parsing, cookies, compression, and error handling around it.

## Run it

```bash
cd 00-fundamentals-of-backend-engineering/code
npm run journey
```

In another terminal:

```bash
curl -v 'http://localhost:8080/hello?name=kode'
```

Watch the server log for:

- the accepted 5-tuple (`remote`, `local`),
- the parsed method/path/version,
- the time between `accept()` and parsing,
- the socket close.

## Inspect the kernel side

With the server running:

```bash
ss -lntp 'sport = :8080'      # listening socket + backlog
ss -tanp 'sport = :8080'      # established / TIME_WAIT connections
tcpdump -i lo -nn 'tcp port 8080'
```

Open a second terminal and run `curl` again. In `tcpdump` you should see:

1. `SYN`, `SYN-ACK`, `ACK` — the three-way handshake.
2. `GET /...` — the request bytes.
3. `HTTP/1.1 200 OK` — the response bytes.
4. `FIN`/`ACK` or `RST` — connection teardown.

## Questions

1. Which part of the output is produced by the kernel, and which by Node?
2. What happens if you send two requests on the same connection? (This server closes after one; why?)
3. Why does the response need `Content-Length` or `Transfer-Encoding: chunked`?
4. What is the difference between the **listen backlog**, the **accept queue**, and the **SYN queue**?

## Going further

- Matching note: [Request journey overview](../../notes/06-request-journey-overview.md) and [syscall walkthrough](../../notes/07-request-journey-syscalls.md)
- [HTTP/1.1 RFC 9112](https://www.rfc-editor.org/rfc/rfc9112)
- [Beej's Guide to Network Programming](https://beej.us/guide/bgnet/)
- [High Performance Browser Networking — HTTP/1.x](https://hpbn.co/http1x/)
