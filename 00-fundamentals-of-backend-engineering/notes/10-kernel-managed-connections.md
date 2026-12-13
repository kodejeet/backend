# How does the Kernel manage backend connections?

**My prediction** — A client's TCP connect finished. My Node handler hasn't logged anything. Where could this connection be right now?

<details><summary>Check my reasoning</summary>

The kernel can hold a completed connection waiting for the process to accept it. The process might also have accepted it and still be waiting for a complete HTTP header, or JavaScript may be busy. I need separate times for accept, parse and handler entry before picking one.

</details>

I label the `accepted` and `parsed request` logs in [lab 01](../code/01-request-journey/raw-tcp-server.js). I ask what a large gap between them tells me and what it cannot tell me about time before accept.

---

## 1. The socket lifecycle

```text
socket() → bind() → listen() → accept() → read()/write() → close()
```

| Syscall | What it does |
|---|---|
| `socket(AF_INET, SOCK_STREAM, 0)` | Allocates a socket, returns a file descriptor |
| `bind(fd, addr, len)` | Assigns local IP + port |
| `listen(fd, backlog)` | Marks the socket passive; starts accepting connections |
| `accept(fd, ...)` | Dequeues one established connection; returns a **new** fd |
| `read()/recv()` | Copies bytes from the socket receive buffer |
| `write()/send()` | Copies bytes into the send buffer |
| `close()` | Starts the TCP close sequence |

The **listening socket** is not the connection. Each accepted connection gets its own file descriptor and its own socket state.

---

## 2. The two queues

```mermaid
flowchart LR
    C["Client SYN"] --> SQ["SYN queue<br/>(half-open)"]
    SQ -->|"SYN-ACK + ACK"| AQ["Accept queue<br/>(established, not yet accepted)"]
    AQ -->|"accept()"| FD["Connected socket fd"]
    FD --> RB["Receive buffer"]
    RB -->|"read()"| APP["Application"]
    FD --> SB["Send buffer"]
    APP -->|"write()"| SB
```

### SYN queue

- Holds connections that have sent SYN but not completed the handshake.
- Bounded by `net.ipv4.tcp_max_syn_backlog`.
- SYN flood protection: **SYN cookies** (`net.ipv4.tcp_syncookies=1`) encode the state in the initial sequence number instead of allocating a queue entry.

### Accept queue

- Holds **fully established** connections waiting for the application to call `accept()`.
- Bounded by the `backlog` passed to `listen()`, capped by `net.core.somaxconn`.
- If it fills, the kernel may drop the final ACK (client retries) or send RST depending on `net.ipv4.tcp_abort_on_overflow`.

```mermaid
stateDiagram-v2
    [*] --> CLOSED
    CLOSED --> LISTEN: socket / bind / listen
    LISTEN --> SYN_RCVD: receive SYN
    SYN_RCVD --> ESTABLISHED: receive ACK
    ESTABLISHED --> CLOSE_WAIT: receive FIN
    CLOSE_WAIT --> LAST_ACK: close()
    LAST_ACK --> CLOSED: receive ACK
    ESTABLISHED --> FIN_WAIT_1: close()
    FIN_WAIT_1 --> FIN_WAIT_2: receive ACK
    FIN_WAIT_2 --> TIME_WAIT: receive FIN
    TIME_WAIT --> CLOSED: 2 × MSL
```

---

## 3. Reading `ss` correctly

```bash
ss -lnt
```

```text
State   Recv-Q  Send-Q  Local Address:Port  Peer Address:Port
LISTEN  0       4096    0.0.0.0:8080         0.0.0.0:*
```

For a **listening** socket:

- **Recv-Q** = current number of established connections in the accept queue.
- **Send-Q** = the backlog limit.

If `Recv-Q` is persistently near `Send-Q`, your application is not calling `accept()` fast enough.

For an **established** socket, `Recv-Q`/`Send-Q` are bytes waiting in the receive/send buffers.

```bash
ss -tan state established
ss -tan state time-wait
ss -s
```

---

## 4. File descriptors and limits

Every socket is a file descriptor. Hitting the limit looks like "too many open files".

```bash
ulimit -n                 # soft limit
ulimit -Hn                # hard limit
cat /proc/sys/fs/file-max # system-wide
lsof -p <pid> | wc -l
```

```bash
# Raise for the current shell
ulimit -n 65535

# systemd service
LimitNOFILE=65535
```

Also watch:

- `fs.file-max`
- `net.ipv4.ip_local_port_range` (client sockets)
- per-process `RLIMIT_NOFILE`

---

## 5. Receive and send buffers

Each socket has a receive buffer and a send buffer.

| Setting | Meaning |
|---|---|
| `net.core.rmem_max` | Max receive buffer size |
| `net.core.wmem_max` | Max send buffer size |
| `net.ipv4.tcp_rmem` | Min / default / max receive buffer |
| `net.ipv4.tcp_wmem` | Min / default / max send buffer |
| `SO_RCVBUF` / `SO_SNDBUF` | Per-socket overrides |

If the receive buffer fills, TCP advertises a **zero window** and the sender stops. That is **backpressure** at the transport layer.

If the send buffer fills, `write()` blocks (blocking socket) or returns `EAGAIN` (non-blocking).

---

## 6. Readiness: epoll

A high-performance server does not block in `read()` per connection. It asks the kernel which sockets are ready:

```c
int epfd = epoll_create1(0);
epoll_ctl(epfd, EPOLL_CTL_ADD, fd, &ev);
int n = epoll_wait(epfd, events, MAX_EVENTS, timeout);
```

- **Level-triggered** (default): you get notified while data is available.
- **Edge-triggered** (`EPOLLET`): you get notified on change; you must drain the socket until `EAGAIN`.

`epoll` is O(ready events), not O(all connections), which is why it scales to hundreds of thousands of sockets.

---

## 7. Common kernel counters

```bash
nstat -az | grep -Ei 'listen|syn|retrans|drop'
```

| Counter | Meaning |
|---|---|
| `TcpExtListenOverflows` | Accept queue overflow — app too slow to `accept()` |
| `TcpExtListenDrops` | Connections dropped from the accept queue |
| `TcpExtSyncookiesSent` | SYN cookies used — SYN queue pressure |
| `TcpRetransSegs` | Retransmitted segments — loss/congestion |
| `TcpExtTCPTimeouts` | TCP timeouts |
| `TcpInErrs` | Malformed packets |
| `TcpExtTCPAbortOnMemory` | Kernel out of socket memory |

```bash
netstat -s | grep -i listen
ss -lnt
```

---

## 8. Tuning cheat sheet

```bash
# Accept queue cap
sysctl -w net.core.somaxconn=4096

# SYN queue cap
sysctl -w net.ipv4.tcp_max_syn_backlog=8192

# SYN cookies (keep on)
sysctl -w net.ipv4.tcp_syncookies=1

# Don't RST on accept queue overflow (drop instead, client retries)
sysctl -w net.ipv4.tcp_abort_on_overflow=0

# Buffer sizes
sysctl -w net.core.rmem_max=16777216
sysctl -w net.core.wmem_max=16777216
```

Persist in `/etc/sysctl.d/99-backend.conf`.

> Tune **after** measuring. A large `somaxconn` won't fix an application that never calls `accept()`; it just hides the symptom longer.

---

## 9. Debugging a slow accept path

```bash
# Is the accept queue full?
ss -lnt

# Is the app calling accept()?
strace -f -e trace=accept4,accept -p <pid>

# Kernel drops?
nstat -az | grep -i listen

# Who owns the socket?
ss -lntp
lsof -i :8080
```

If `Recv-Q` grows and `accept()` is not being called, look at the event loop or thread pool. If `TcpExtListenOverflows` grows, the backlog is too small **or** the app is too slow.

---

## 10. Further reading

- Cloudflare: SYN packet handling in the wild — <https://blog.cloudflare.com/syn-packet-handling-in-the-wild/>
- Linux `listen(2)` — backlog semantics — <https://man7.org/linux/man-pages/man2/listen.2.html>
- `listen(2)` — <https://man7.org/linux/man-pages/man2/listen.2.html>
- `accept(2)` — <https://man7.org/linux/man-pages/man2/accept.2.html>
- `tcp(7)` — <https://man7.org/linux/man-pages/man7/tcp.7.html>
- `epoll(7)` — <https://man7.org/linux/man-pages/man7/epoll.7.html>
- `ss(8)` — <https://man7.org/linux/man-pages/man8/ss.8.html>
- Linux IP sysctl reference — <https://www.kernel.org/doc/Documentation/networking/ip-sysctl.txt>
- The Linux Programming Interface (book) — <https://man7.org/tlpi/>
