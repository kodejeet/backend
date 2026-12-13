# 05 — When do you use threads? Processes, workers, and async I/O

**My prediction** — I run `fib(20)` and `fib(38)` on the main thread. Both say zero interval ticks. Did they cause the same delay?

<details><summary>Check my reasoning</summary>

I schedule an interval and clear it before the current turn returns, so neither run can show a tick. A separate one-shot timer stays scheduled. If the 100 ms timer runs after 390 ms, I measure about 290 ms of lateness. I compare elapsed time and responsiveness separately.

</details>

I run all three scripts with the same `FIB_N`. I write the answer, elapsed time and evidence of other work happening while I waited. When I lower N until the worker finishes in under 100 ms, zero ticks becomes a perfectly reasonable result.

## Concept

Node runs your JavaScript on **one main thread**. That does not mean it can only do one thing at a time:

- **Non-blocking I/O** lets the OS (via `epoll`/`kqueue`) notify Node when a socket is readable, so one thread can manage thousands of connections.
- **libuv thread pool** (default 4 threads) handles blocking operations such as `fs`, DNS, `crypto`, and zlib. Those callbacks still run on the main thread.
- **Worker threads** run JavaScript on another thread, for CPU-bound work.
- **Child processes** run a separate program with its own memory and event loop, for isolation.

The question is not "threads or no threads". It is **what kind of work is blocking progress**:

| Workload | Best tool |
|---|---|
| Waiting on network/disk | Async I/O, with pool threads for many filesystem calls |
| Hashing, image resize, JSON of 100 MB | Worker thread or native addon |
| Crash isolation, separate memory | Child process |
| CPU-bound work that can be split | Worker pool (`piscina`, `workerpool`) |
| Long-running background jobs | Queue + separate worker process |

## Run the labs

```bash
cd 00-fundamentals-of-backend-engineering/code

npm run threads:blocking   # event loop stalls
npm run threads:worker     # main loop stays responsive
npm run threads:child      # separate process, IPC result
```

I hold the input steady first. Then I repeat all three runs with a smaller value.

```bash
FIB_N=38 npm run threads:blocking
FIB_N=38 npm run threads:worker
FIB_N=38 npm run threads:child
```

Compare wall-clock time and timer ticks. The worker/child versions may be slightly slower for small `N` because of startup overhead; the win is responsiveness, not raw single-task speed.

## What to observe

- `blocking.js`: the interval is cleared in the same turn, so I get zero ticks even with a tiny input. I use the separate 100 ms timer to measure how late a callback runs.
- `worker.js`: for a long enough computation, I see ticks while the worker runs.
- `child-process.js`: the parent keeps ticking; the child has a different PID.

## libuv thread pool

Some "async" APIs are not truly non-blocking; they are offloaded to libuv's pool:

```bash
UV_THREADPOOL_SIZE=8 node 05-threads/blocking.js   # does not help CPU-bound JS
```

`UV_THREADPOOL_SIZE` affects `fs`, `dns.lookup`, `crypto.pbkdf2`, `zlib`, etc. It does **not** make a CPU-bound JavaScript loop concurrent. For that you need workers or processes.

Check the default:

```js
console.log(process.env.UV_THREADPOOL_SIZE || 4);
```

## Worker threads vs child processes

| | Worker thread | Child process |
|---|---|---|
| Memory | Shared process, separate isolate | Separate address space |
| Startup | Faster | Slower |
| Crash isolation | Process can still crash | Parent survives child crash |
| Communication | `postMessage`, `SharedArrayBuffer` | IPC, sockets, files |
| Best for | CPU-bound JS, parallel data processing | Fault isolation, separate memory, different runtime |

## Production notes

- Do not spawn a worker per request; use a bounded pool.
- Set a queue limit and a timeout; otherwise a CPU spike becomes an outage.
- Keep workers stateless; send input and receive output.
- Monitor event-loop lag (`perf_hooks.monitorEventLoopDelay`) and worker queue depth.
- For I/O-bound services, adding threads usually hurts; fix the I/O or use async APIs.

## Questions

1. Why doesn't `UV_THREADPOOL_SIZE=100` make a CPU-bound loop faster?
2. When is a child process better than a worker thread?
3. What happens to in-flight requests when the event loop is blocked for 2 seconds?
4. How would you bound a worker pool and handle a full queue?
5. Why is `JSON.parse` of a huge payload a CPU problem even though the network is async?

## Going further

- Matching note: [When do you use threads?](../../notes/03-when-to-use-threads.md)
- [Node.js — Worker threads](https://nodejs.org/api/worker_threads.html)
- [Node.js — Don't block the event loop](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop)
- [libuv — Thread pool](https://docs.libuv.org/en/v1.x/threadpool.html)
- [piscina](https://github.com/piscinajs/piscina)
