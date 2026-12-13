# Notes index — Fundamentals of Backend Engineering

Each note opens with something I can get wrong. I answer from memory, open the reasoning and run the linked experiment. [My first session](../START-HERE.md) connects multiple notes to a single request.

The original checklist reports 8 sections, 64 lectures and about 20 hours. Adding up the section rows gives **63** items, with 49 local videos and 14 companion topics. The 14 durations add up to 4h 27m 35s. I keep the one-item discrepancy explicit because the checklist alone can't tell me which item accounts for it.

## Checklist

### Section 1 — Introduction

- [x] **Course Notes** — 3:30 → [01-course-notes.md](01-course-notes.md)

### Section 3 — Protocols

- [x] **HTTPS, TLS, Keys and Certificates** — 1:01:38 → [02-https-tls-keys-certificates.md](02-https-tls-keys-certificates.md)

### Section 5 — Backend Execution Patterns

- [x] **When do you use threads?** — 1:40 → [03-when-to-use-threads.md](03-when-to-use-threads.md)

### Section 6 — Proxying and Load Balancing

- [x] **WebSocket Proxying** — 23:21 → [04-websocket-proxying.md](04-websocket-proxying.md)

### Section 7 — Extras

- [x] **How I design software** — 5:25 → [05-how-i-design-software.md](05-how-i-design-software.md)
  *(the local `.html` file is the article text only; the video is missing)*

### Section 8 — Bonus Topics

- [x] **The Journey of a Request to the Backend** — 4:51 → [06-request-journey-overview.md](06-request-journey-overview.md)
- [x] **The Journey of a Request to the Backend (Video)** — 12:20 → [07-request-journey-syscalls.md](07-request-journey-syscalls.md)
- [x] **JSON Web Token (JWT), its Pros and Cons** — 56:37 → [08-jwt-pros-and-cons.md](08-jwt-pros-and-cons.md)
- [x] **SELECT COUNT (*) and Backend Performance** — 20:15 → [09-select-count-performance.md](09-select-count-performance.md)
- [x] **How does the Kernel manage backend connections?** — 4:55 → [10-kernel-managed-connections.md](10-kernel-managed-connections.md)
- [x] **Running out of TCP Ports** — 18:32 → [11-running-out-of-tcp-ports.md](11-running-out-of-tcp-ports.md)
- [x] **Postgres failure caused by a Cisco router (TCP issue)** — 1:39 → [12-postgres-cisco-tcp-failure.md](12-postgres-cisco-tcp-failure.md)
- [x] **Building Secure Backend Applications (OWASP)** — 27:47 → [13-owasp-secure-backend.md](13-owasp-secure-backend.md)
- [x] **HTTP Graceful Connection Shutdown** — 25:05 → [14-http-graceful-shutdown.md](14-http-graceful-shutdown.md)

## Section-by-section status

| # | Section | Local / Official | Status |
|---|---|---|---|
| 1 | Introduction | 3 / 4 videos (+ downloads as files) | Note added for **Course Notes** |
| 2 | Backend Communication Design Patterns | 11 / 11 | Complete locally |
| 3 | Protocols | 13 / 14 | Note added for **HTTPS/TLS** |
| 4 | Many ways to HTTPS | 7 / 7 | Complete locally |
| 5 | Backend Execution Patterns | 12 / 13 | Note added for **threads** |
| 6 | Proxying and Load Balancing | 2 / 3 | Note added for **WebSocket proxying** |
| 7 | Extras | 1 / 2 videos (+ article) | Note added for **How I design software** |
| 8 | Bonus Topics | 0 / 9 | All 9 notes added |

> Local video filenames were renumbered sequentially, so they *look* complete. Compare titles, not numbers. The recorded durations add up as follows. `15:34:48 + 4:27:35 = 20:02:23` ≈ 20h 2m.

## Reading order

1. **Request path:** 01 → 06 → 07 → 02
2. **Execution:** 03 → 10 → 11
3. **Proxying and realtime:** 04
4. **Data and security:** 08 → 09 → 13
5. **Operations:** 12 → 14 → 05

## Study loop

1. Skim the note and its diagrams.
2. Run the matching lab from [`../code/`](../code/README.md).
3. Watch the lecture (if available) and pause at each diagram.
4. Answer the questions in the lab README.
5. Add a one-paragraph summary in your own words.

## Lab setup

| Tool | Why |
|---|---|
| `curl`, `openssl`, `dig` | Inspect HTTP/TLS/DNS by hand |
| `tcpdump`, Wireshark | See handshakes, retransmits, resets |
| `ss`, `nstat`, `sysctl` | Inspect kernel sockets and TCP state |
| Node.js 24, Bash, OpenSSL | Run the automated lab suite |
| PostgreSQL server tools | Run lab 08 in an isolated cluster |
| Docker (optional) | nginx, Envoy, HAProxy |
| `k6` or `wrk` | Load-test connection behaviour |

## Official links

- Source code: <https://github.com/hnasr/backend-course-code>
- Instructor GitHub: <https://github.com/hnasr>
- Instructor YouTube: <https://www.youtube.com/@hnasr>
- Free books: [HPBN](https://hpbn.co/), [OSTEP](https://pages.cs.wisc.edu/~remzi/OSTEP/), [Beej's Guide](https://beej.us/guide/bgnet/)
- RFC index: <https://www.rfc-editor.org/>

## Note conventions

- **Bold callouts** mark the one idea worth remembering.
- Mermaid diagrams render on GitHub and in most Markdown viewers.
- I check the target before I run a command. Some snippets describe system settings or deployment changes. I keep them on paper unless I have a disposable environment.
- "Further reading" is deliberately short: 3–5 high-quality links instead of a link dump.
