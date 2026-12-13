# When do you use threads?

**My prediction** — My handler is marked `async`. It runs `fib(38)` before its first `await`. A second request just wants `/health`. Which line lets that second handler run?

<details><summary>Check my reasoning</summary>

None of the recursive calls yield. The first handler keeps executing JavaScript on the main thread until it yields or returns. Even `await Promise.resolve(fib(38))` evaluates fib first. A worker lets the main thread handle other callbacks while it waits.

</details>

I use [lab 05](../code/05-threads/README.md) and write down two numbers separately. How long until I have the result? How late was an unrelated 100 ms callback? Which one would a health check notice?

---

## 1. What a thread actually is

A **thread** is a unit of execution inside a process. Threads in the same process share:

- the address space (heap, globals, file descriptors)
- the code
- open sockets and files

Each thread has its own:

- stack
- registers
- program counter
- thread-local storage

```mermaid
flowchart TB
    subgraph P["Process"]
        H["Heap / globals / file descriptors (shared)"]
        T1["Thread 1<br/>stack + registers"]
        T2["Thread 2<br/>stack + registers"]
        T3["Thread 3<br/>stack + registers"]
    end
    T1 --> H
    T2 --> H
    T3 --> H
```

Because they share memory, threads are **cheap to communicate with** and **dangerous to share state with**.

---

## 2. When threads are the right tool

| Situation | Why threads help |
|---|---|
| **Blocking I/O with moderate concurrency** | One thread can block on `read()` while others make progress |
| **CPU-bound work on multiple cores** | Threads run in parallel on different cores |
| **Shared in-memory state** | Cache, connection pool, metrics — no IPC/serialization |
| **Background work** | Timers, async logging, GC helpers, prefetching |
| **Existing blocking libraries** | You can't rewrite a driver to be async; run it in a thread |

## 3. When threads are the wrong tool

| Situation | Better choice |
|---|---|
| **CPU-bound Python** | `multiprocessing` (the GIL serializes Python bytecode) |
| **Need crash isolation** | Separate processes/containers |
| **Very high connection counts, mostly idle** | Event loop / async I/O (epoll, kqueue, io_uring) |
| **Shared-nothing stateless workers** | Processes or containers |
| **Heavy lock contention** | Sharding, actor model, message passing, or fewer shared structures |
| **Simple low-traffic service** | One process, blocking code — don't add complexity |

> Threads don't make a CPU-bound program faster than the number of cores. They make a **waiting** program faster.

---

## 4. Decision flowchart

```mermaid
flowchart TD
    A["New backend task"] --> B{"Is the work CPU-bound?"}
    B -- Yes --> C{"Need shared memory?"}
    C -- Yes --> D["Threads<br/>(native, multicore)"]
    C -- No --> E["Processes / containers<br/>(isolated, parallel)"]
    B -- No --> F{"Mostly waiting on I/O?"}
    F -- Yes --> G{"Tens of thousands<br/>of connections?"}
    G -- Yes --> H["Event loop / async I/O<br/>epoll, kqueue, io_uring"]
    G -- No --> I["Thread pool<br/>(bounded, blocking I/O)"]
    F -- No --> J["Measure first —<br/>don't guess"]
```

A second question to ask: **what happens when a thread blocks?** If the answer is "another thread picks up work", a pool works. If the answer is "the whole process stalls", you need async or more threads.

---

## 5. Execution models you'll meet

### Thread per connection

```mermaid
flowchart LR
    L["Listener"] --> A["Acceptor"]
    A --> T1["Thread 1 → connection 1"]
    A --> T2["Thread 2 → connection 2"]
    A --> T3["Thread 3 → connection 3"]
    A --> T4["Thread N → connection N"]
```

Simple, but memory and context-switch cost grow with connections. Classic Apache prefork / early Tomcat style.

### Thread pool + queue

```mermaid
flowchart LR
    L["Listener"] --> A["Acceptor"]
    A --> Q["Work queue"]
    Q --> W1["Worker 1"]
    Q --> W2["Worker 2"]
    Q --> W3["Worker 3"]
```

Bounded concurrency, backpressure via the queue, but a slow task can starve the pool.

### Event loop (single-threaded async)

```mermaid
flowchart LR
    E["epoll / kqueue"] --> R["Ready events"]
    R --> H["Handlers (non-blocking)"]
    H --> E
```

One thread handles thousands of sockets. Any blocking call stalls **everything**. CPU-heavy work must be offloaded.

### Hybrid: event loop + worker pool

```mermaid
flowchart LR
    E["Event loop"] --> Q["Offload queue"]
    Q --> W1["Worker thread / process"]
    Q --> W2["Worker thread / process"]
    W1 --> E
    W2 --> E
```

Node's `worker_threads`, Python's `run_in_executor`, Go's scheduler, and Java virtual threads all blur these lines.

---

## 6. Sizing a thread pool

**CPU-bound:** `threads ≈ number of cores` (sometimes cores + 1 to cover page faults).

**I/O-bound:** the classic Brian Goetz formula:

```text
threads = cores × target_utilization × (1 + wait_time / compute_time)
```

Example: 8 cores, 90% target, 90 ms waiting, 10 ms computing:

```text
8 × 0.9 × (1 + 90/10) = 8 × 0.9 × 10 = 72 threads
```

**Little's Law** is the sanity check:

```text
L = λ × W
concurrency = requests_per_second × time_in_system
```

If you serve 1,000 req/s and each takes 50 ms, you need ~50 in flight. If each blocks for 2 s, you need ~2,000.

> Always measure. Pool sizes interact with the database pool, the load balancer, and the kernel accept queue.

---

## 7. The real cost of threads

| Cost | Detail |
|---|---|
| **Stack memory** | Default 8 MB virtual on Linux (RSS is smaller, but plan for it) |
| **Context switches** | Saving/restoring registers, cache pollution |
| **Lock contention** | More threads → more contention → less throughput |
| **Debugging** | Races, deadlocks, heisenbugs |
| **Tail latency** | Queueing delays grow non-linearly near saturation |
| **TLS/DB pools** | Each thread may hold a connection; pool exhaustion follows |

```mermaid
flowchart LR
    A["More threads"] --> B["More parallelism"]
    B --> C["But more contention + context switches"]
    C --> D["Throughput plateaus, latency rises"]
```

---

## 8. Language-specific notes

| Runtime | Model | Gotcha |
|---|---|---|
| **Node.js** | Single event loop + libuv pool (default 4 threads) | CPU work blocks the loop; use `worker_threads` |
| **Python** | OS threads + GIL | Threads help I/O, not CPU; use `multiprocessing` for CPU |
| **Go** | M:N goroutines on OS threads | `GOMAXPROCS` controls parallel CPU; goroutines are cheap, not free |
| **Java** | Platform threads; virtual threads (JDK 21+) | Virtual threads shine for blocking I/O; pinning can still occur |
| **Rust** | `async`/`await` + Tokio | Don't block the async executor; use `spawn_blocking` |

### Python: thread pool for I/O

```python
from concurrent.futures import ThreadPoolExecutor
import requests

urls = ["https://example.com"] * 20

def fetch(url):
    return requests.get(url, timeout=5).status_code

with ThreadPoolExecutor(max_workers=16) as pool:
    print(list(pool.map(fetch, urls)))
```

### Node.js: don't block the event loop

```js
import { Worker } from "node:worker_threads";

const worker = new Worker(new URL("./hash-worker.js", import.meta.url));
worker.on("message", (result) => console.log("hash:", result));
worker.postMessage({ password: "hunter2" });
```

### Go: goroutines are not OS threads

```go
var wg sync.WaitGroup
for i := 0; i < 1000; i++ {
    wg.Add(1)
    go func(id int) {
        defer wg.Done()
        // blocking I/O is fine; the scheduler multiplexes
    }(i)
}
wg.Wait()
```

---

## 9. Tie-in to the course

The execution-pattern lectures describe **listener → acceptor → reader**:

- A **listener** socket waits for connections.
- An **acceptor** thread calls `accept()`.
- **Reader** threads (or an event loop) read and process data.

Threads are one way to build that pipeline. The alternative is an event loop with non-blocking sockets. Most production servers are hybrids.

See also:
- The *Process and The Thread* lecture
- The *Listener, The Acceptor and the Reader* lecture
- [How does the Kernel manage backend connections?](10-kernel-managed-connections.md)

---

## 10. Further reading

- Operating Systems: Three Easy Pieces — concurrency chapters: <https://pages.cs.wisc.edu/~remzi/OSTEP/>
- POSIX threads man pages: <https://man7.org/linux/man-pages/man7/pthreads.7.html>
- The Go scheduler (Daniel Morsing) — <https://morsmachine.dk/go-scheduler>
- Node.js event loop: <https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick>
- Node.js worker threads: <https://nodejs.org/api/worker_threads.html>
- Python GIL: <https://wiki.python.org/moin/GlobalInterpreterLock>
- Java virtual threads: <https://docs.oracle.com/en/java/javase/21/core/virtual-threads.html>
- Little's Law explainer: <https://en.wikipedia.org/wiki/Little%27s_law>
- Amdahl's Law: <https://en.wikipedia.org/wiki/Amdahl%27s_law>
