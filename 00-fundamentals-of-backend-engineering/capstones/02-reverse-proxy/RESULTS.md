# Results — reverse proxy, Node vs Go

> Historical run. These numbers use the original requested duration as the denominator. The [current harness](bench/run.js) measures from the first worker start through the last completion. I rerun both sides with the same harness before comparing. [Check the arithmetic](../check-clock.js).

Measured on the same machine, same payload, same client pool, same origin.

## What was measured

Three request paths:

```
direct      4 client processes ──────────────────────────▶ origin
node-proxy  4 client processes ──▶ Node proxy ───────────▶ origin
go-proxy    4 client processes ──▶ Go proxy   ───────────▶ origin
```

- Origin: a 30-line Node server returning 128 bytes with an explicit
  `Content-Length`.
- Proxy: the implementation in this directory, one CPU per proxy process
  (`GOMAXPROCS=1` for the Go single-core run).
- Load: 64 keep-alive connections, one request at a time per connection, 2 s
  warmup, 5 s measured, 3 runs; medians reported. Four load-generator processes
  own four CPUs so the clients do not share a core with either server.
- Pinning: origin on CPU 0, proxy on CPU 2 (CPUs 0 and 1 are SMT siblings on
  this machine), clients on CPUs 8-11. The extra Go run uses CPUs 2-5 with
  `GOMAXPROCS=4`.
- `p50`/`p99` are client-observed, at saturation, so they include proxy queueing.

## Caveats that matter

**The host clock is not stable.** This machine runs the `powersave` governor and
sat at roughly 1.2-1.3 GHz during these runs (well below its 4.6 GHz rating).
The harness samples `scaling_cur_freq` during each run and stores the average, so
the numbers are comparable *within this run* but are not a statement about a
boosted desktop or a server CPU. Earlier runs at a higher clock produced ~3x the
absolute throughput with the same ratios.

**The direct baseline is client-bound.** A trivial Node server served ~26k
req/s and a trivial Go server ~38k req/s with this same client pool at this
clock, so the direct path is limited by the load generators, not by the origin.
That makes the "vs direct" column a lower bound on the proxy's cost: the origin
had headroom the clients could not use.

**The proxy is the bottleneck when proxied.** The proxy terminal has to parse
two HTTP messages (client request, upstream response), serialize two, and copy
both bodies. Its single core saturates before the origin or the clients do.

## Results

| Path | Throughput | vs direct | p50 | added p50 | p99 | added p99 | proxy RSS |
|---|---:|---:|---:|---:|---:|---:|---:|
| direct (origin only) | 35,288 req/s | — | 1.57 ms | — | 4.83 ms | — | — (origin 76.0 MB) |
| Node proxy, 1 core | 6,448 req/s | −81.7% | 8.02 ms | +6.46 ms | 45.28 ms | +40.45 ms | 102.3 MB |
| Go proxy, 1 core | 10,564 req/s | −70.1% | 5.18 ms | +3.61 ms | 13.10 ms | +8.27 ms | 15.8 MB |
| Go proxy, 4 cores | 18,147 req/s | −48.6% | 2.91 ms | +1.35 ms | 11.12 ms | +6.29 ms | 18.7 MB |

Origin peak RSS was 72-76 MB in every configuration, so the proxy column is
roughly the added memory of the proxy process itself. Per-run values, including
each process separately, are in `bench/results.json`.

Code size, same contract and comment style: Node 594 lines in one file; Go
1,033 lines across five files. Go spends lines on explicit types, error returns,
and per-file structure, not on more behaviour.

### Calibration at the same clock and client pool

| Server, one core | Throughput |
|---|---:|
| Trivial Go HTTP server (capstone 01) | 38.4k req/s |
| Trivial Node HTTP server (capstone 01) | 26.3k req/s |

This is the number to divide by: a proxy that retains ~27% of a trivial Go
server's throughput is paying for a second full HTTP transaction, not for a
pathological bug.

## What the numbers say

1. **A proxy costs roughly 3-4x a plain server per request.** The Go proxy kept
   ~27% of a trivial Go server's throughput; the Node proxy kept ~25% of a
   trivial Node server's. Two parses, two serializations, two sockets, and
   header filtering are the price of being in the middle. Proxies scale
   horizontally because of this, not because they are cheap.

2. **Go wins on one core here.** 1.64x the throughput of Node, 36% lower p50,
   and a much shorter p99 (13 ms vs 45 ms). The Node tail is the single event
   loop queueing every proxied request behind every other one; one slow moment
   shows up in every connection.

3. **Go uses ~6.5x less memory for the proxy** (15.8 MB vs 102.3 MB). Node's
   heap, per-request objects, and buffers dominate at this concurrency. The
   origin's own memory is unchanged.

4. **Go scales, but not linearly.** Four CPUs gave 1.72x. Two of the four are
   E-cores at this clock, and the workload is syscall- and copy-heavy. The
   clients were also near their ceiling (a trivial Go server peaked at ~38k).

5. **Latency grows when the proxy saturates.** At 8 connections the Go proxy
   served ~13.5k req/s at ~0.5 ms p50; at 64 connections throughput *fell* to
   ~10k while p50 rose to ~5.5 ms. Queueing plus more per-request work at higher
   connection counts. Throughput alone hides this; the tail does not.

## The bug the benchmark found

The first Go implementation used `io.Copy(w, response.Body)`. `io.Copy`
allocates a 32 KiB buffer per call when the destination does not implement
`ReaderFrom` — which is the case for an `http.ResponseWriter` wrapper. At tens of
thousands of responses per second that is hundreds of MB/s of garbage, and the
GC showed up as CPU time:

| Go proxy, 1 core, 8 connections | Throughput |
|---|---:|
| `io.Copy` per response | 18.5k req/s |
| Pooled 32 KiB copy buffer | 38.5k req/s |

(Those two probe runs were at the higher clock; the ratio is the point.) The fix
is `sync.Pool` + `io.CopyBuffer` in `go/proxy.go`. This is exactly the kind of
thing that does not show up in a conformance test.

## Chaos drill

`npm run chaos:go` (or `chaos:node`) keeps load running while killing both
origins, then restarts one:

```
2.0s  SIGKILL origin A
3.6s  SIGKILL origin B      (nothing is available)
5.6s  origin A restarted
```

Both implementations passed all five assertions: the proxy stayed alive, the
all-down window was observed, it returned errors instead of hanging, traffic
recovered without a restart, and requests kept succeeding around the outage.

| Implementation | All-down window | Healthy again after restart | Successful requests | Errors (fast 503s) |
|---|---:|---:|---:|---:|
| Node | 1.75 s | 0.38 s | 59,276 | 64,214 |
| Go | 2.00 s | 0.37 s | 91,517 | 74,181 |

The error counts look large because a `503` is cheap: during the outage the
proxy answered ~26k req/s instead of proxying ~10k, and the load generator
retried continuously. What matters is that errors were *fast and bounded*, not
queued behind the dead origins, and that the success stream resumed within the
same second the origin was healthy again.

The drill exposed one behaviour worth knowing: the proxy keeps sending traffic
to a killed origin until the next health check (200 ms in this drill) marks it
unhealthy. Requests in that window incur a failed attempt plus a retry, which is
visible as the `retries` counter in the timeline. That is the cost of active
health checking at an interval; passive failure detection would shorten it.

Raw timelines: `bench/chaos-results-node.json`, `bench/chaos-results-go.json`.

## Reproduce

```bash
npm run build:go
npm test            # 20/20 conformance tests, both implementations
npm run bench       # 3 runs x 5 s, writes bench/results.json
npm run chaos:go    # failure drill
```

The harness prints instructions and raw JSON; `bench/results.json` contains the
machine description, per-run samples, per-process RSS, average clock, and code
line counts.
