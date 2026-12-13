# I killed my server. How did I still get a 200?

I'm halfway through loading a page. A deploy starts. My first request finishes perfectly, but if I open another tab right now I get “connection refused”.

My first instinct is that one of those observations has to be wrong. So I draw the two things I've been calling “the server”.

```text
                         before SIGTERM          after SIGTERM
listening socket         accepts new clients     closed
connection with tab A    doing work              still doing that work
connection with tab B                            can't get in
```

The listener's job is to let people in. Once A gets in, it has its **own socket**. That's the whole trick. Now I have a harder question. How long am I willing to wait for A?

## My first ten minutes

I run each block from this directory. Node 24 is enough for this first experiment. The test starts its own server and waits for the slow request to start before it signals the process.

```bash
cd ~/projects/backend/backend/00-fundamentals-of-backend-engineering
node --test --test-name-pattern=shutdown code/test/labs.test.js
```

Before I press Enter, I draw a 450 ms request twice. On the first line the deadline is 1,500 ms after the signal. On the second it's 120 ms. For each one I write down **what my client will see** and **what the process will report**.

<details><summary>What the two runs showed me</summary>

```text
A  start ─ SIGTERM ─────────────── 200 and full body ─ exit 0
B  start ─ SIGTERM ─ 120 ms ─ disconnect ─ exit 1
```

The original B disconnected and still exited 0. I had two bits of code racing to report the outcome. The deadline destroyed the last socket. That let the regular close callback run before the fallback timer could exit with 1.

In [the fixed server](code/10-graceful-shutdown/server.js) I look for `process.exitCode = 1` right before `socket.destroy()`. Now both paths know the drain failed. In [the test](code/test/labs.test.js) I check that the client read the body as well as the status.

A fresh TCP connection after the listener closes can fail before the app can send HTTP. A `503` requires a request that still reaches the handler. I try the [manual two-client version](code/10-graceful-shutdown/README.md) to see that difference.

</details>

**Can I transfer it?** Say my handler saved a book to the database just before the socket closed. Can I tell from a disconnected client whether it's safe to save again? I leave that question open until the proxy exercise.

## I follow a book all the way back to my terminal

I used to say “GET returns the book”. That's too vague to debug. I follow `GET /api/books/1` in the [Node server](capstones/01-http-server/node/server.js) and then [Go](capstones/01-http-server/go/main.go).

```text
a stream of bytes
  → enough bytes for one request?
  → method and path
  → one book from an in-memory collection
  → JSON bytes
  → ETag for those bytes
  → status, headers, maybe a body
  → what bytes will my client read next?
```

I can skip drawing DNS, TLS, a proxy and Postgres on this particular loopback test. If I add them later I draw each new connection separately.

```bash
(cd capstones/01-http-server && TARGETS=node node --test --test-name-pattern=ETag test/conformance.test.js)
```

<details><summary>Why zero body bytes can go with a length of 87</summary>

| Request for the same book | Status | Content-Length | Body bytes |
|---|---:|---:|---:|
| GET | 200 | 87 | 87 |
| HEAD | 200 | 87 | 0 |
| GET with the matching `If-None-Match` | 304 | omitted | 0 |

87 is the size of this particular JSON representation. HEAD tells me how big a GET would be. The 304 tells me I can reuse my copy. Both servers used to write `Content-Length: 0` on that 304. If they include a length there, it has to describe the corresponding 200 representation. I chose to omit it. [HTTP length rules](https://www.rfc-editor.org/rfc/rfc9110.html#section-8.6)

Here's why I send another GET on **the same connection**. If the server accidentally wrote a body after the 304, a parser expecting the next HTTP status line would bump into those leftover bytes. Closing after every request could hide the mistake.

</details>

Now I write [the 15-line version of the reader](practice/README.md) myself. I make it work when the last newline arrives alone and when two requests arrive together.

## One experiment per study session

I pick a row. I make a prediction, run the smallest check and explain the result out loud. Then I change one thing. If I can still predict the outcome the next day without the file open, I move on.

| What I want to understand | What I actually do | What I should be able to explain |
|---|---|---|
| [01](notes/01-course-notes.md) · [06](notes/06-request-journey-overview.md) · [07](notes/07-request-journey-syscalls.md) | Compare [raw TCP](code/01-request-journey/README.md) with [the router](code/02-http-routing/README.md). Send a name containing é. | Why a chunk, a request and a character are three different units |
| [02 · TLS](notes/02-https-tls-keys-certificates.md) | Follow the redirect in [lab 03](code/03-https-tls/README.md) and locate the certificate check on each side. | Why a successful curl request can report `clientCertificateAuthorized: false` |
| [03 · threads](notes/03-when-to-use-threads.md) | Hold the input fixed in [lab 05](code/05-threads/README.md) and compare a timer with completion time. | How my worker can finish later while other requests get served sooner |
| [10 · connections](notes/10-kernel-managed-connections.md) · [11 · ports](notes/11-running-out-of-tcp-ports.md) | Match the two ends of each connection in [lab 07](code/07-tcp-ports/README.md). | What the kernel can finish before my JavaScript runs |
| [04 · proxying](notes/04-websocket-proxying.md) | Open two tabs in [lab 06](code/06-websocket/README.md), then two SSE streams in [lab 11](code/11-realtime-patterns/README.md). | Which message is an echo, a broadcast, a new snapshot or a replay |
| [08 · JWT](notes/08-jwt-pros-and-cons.md) · [13 · app controls](notes/13-owasp-secure-backend.md) | Compare [the signed token](code/04-jwt-auth/README.md) and [the session ID](code/09-owasp/README.md) after a restart. | Where the role lives and which state survives |
| [09 · counts](notes/09-select-count-performance.md) | Run [lab 08](code/08-postgres-count/README.md) and explain each column before scrolling down. | How a correct grand total can hide two wrong authors |
| [12 · database outage](notes/12-postgres-cisco-tcp-failure.md) · [14 · deploys](notes/14-http-graceful-shutdown.md) | Contrast an idle pool connection with [a forced shutdown](code/10-graceful-shutdown/README.md). | What evidence separates a pool delay from a lost connection |
| [05 · design](notes/05-how-i-design-software.md) | Draw a write, commit and lost response. Compare the [HTTP server](capstones/01-http-server/README.md) and [proxy](capstones/02-reverse-proxy/README.md). | How many times the write might have reached an origin |

## Three numbers I make myself defend

**390 ms.** In one local run `fib(38)` took 389 ms on the main thread. My 100 ms timer fired after 390 ms. That's about 290 ms late. A worker took 402 ms and the main thread still logged four ticks. Both answers were 39,088,169. If I only timed the calculation I'd miss what changed for everyone else. My machine will give me different times each run.

```bash
(cd code && FIB_N=38 npm run threads:blocking && FIB_N=38 npm run threads:worker)
```

**200,000.** I move one post. Every global total still says 200,000. The stored counts for authors 2 and 3 used to say 200 and 200 while the real rows said 199 and 201. The fixed trigger updates both. The materialized view still says 200 and 200 until refresh. I compare the two columns before deciding which one is wrong.

```bash
bash code/08-postgres-count/run.sh
```

**10 requests per second.** I start a single request during a 100 ms window. It takes roughly 300 ms to finish. Dividing one by 0.1 gives me 10. But I counted the completion and threw away most of its time. The [clock check](capstones/check-clock.js) includes that time, so I get roughly three per second. This tiny run tests the arithmetic. For a performance comparison I'd use longer repeated runs with matched inputs and check the errors and tail latency.

```bash
node capstones/check-clock.js
```

## Back to the lost save

```bash
(cd capstones/02-reverse-proxy && TARGETS=node node --test --test-name-pattern=502 test/proxy.test.js)
```

<details><summary>What I would say in an interview</summary>

My client knows it didn't receive a usable reply. It can't know whether the server committed the write. In [these tests](capstones/02-reverse-proxy/test/proxy.test.js) GET can try a second origin after a 502. The POST reaches A once and B zero times. I verify both origin counts.

For a save that must survive retries, I'd give one intended operation a stable key scoped to the user. I'd store the key and result transactionally with the write. Two attempts with the same key need a uniqueness rule. If the same key arrives with different contents I'd reject the conflict. That's a design exercise. The demo book store is in memory.

</details>

## Tomorrow I close this file first

```bash
python3 study.py -n 3
python3 study.py labs --topic shutdown --replay
python3 study.py --list
node practice/check.js --start
```

[The tutor](study.py) reads 27 prompts straight out of the notes, labs and capstones. I type a guess or say it aloud, press Enter and grade myself. `a` brings it back next session. `g` spaces it by 1, 3, 7, 14 and then 30 days. `s` skips. `q` quits at grading, `/q` while answering. Only my grade level and next review date are stored locally in `.study-progress.json`. I use `--replay` to practise early. Grading a replay updates the schedule too.

Then I open [the three coding exercises](practice/README.md). My own work goes in `practice/mine.js`. I add a case the supplied checks missed and explain the bug it would catch.

[All lessons and commands](README.md) · [Lab requirements](code/README.md) · [The two working capstones and future projects](capstones/README.md)
