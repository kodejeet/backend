# Fundamentals of Backend Engineering — Study Pack

A structured companion to Hussein Nasser's **Fundamentals of Backend Engineering** course, built around the gaps in my local copy and the labs I wanted to run.

> **Official course:** 8 sections · 64 lectures · 20h 2m
> **Local video copy:** 49 lectures · 15h 34m 48s
> **Notes + labs here:** 14 missing lectures · 4h 27m 35s of material

The local copy was missing 14 lectures. Instead of skipping them, this folder contains:

- **14 study notes** — original companions (not transcripts) with diagrams, commands, and links.
- **11 hands-on labs** — zero-dependency Node.js code for the ideas that are hard to learn by reading alone.
- **Capstones** — larger systems built from scratch, tested, benchmarked, and deliberately broken. [Start here](capstones/README.md); capstone 01 is an HTTP/1.1 server in both Node and Go.
- **Proxy/TLS configs** — nginx, HAProxy, and Envoy references.

## How to use this pack

1. **Read the note first** for the mental model and diagrams.
2. **Run the matching lab** and observe the behaviour with real commands.
3. **Watch the lecture** (if you have it) and map it back to the note.
4. **Answer the checkpoint questions** in the lab README.
5. **Write a 5-line summary** in your own words. If you can't, re-read the note.

For lectures that are present in the local copy, use the note as a refresher and the lab as a sanity check.

## Notes

| # | Note | Missing lecture | Duration |
|---|---|---|---|
| 01 | [Course notes](notes/01-course-notes.md) | Course Notes (Section 1) | 3:30 |
| 02 | [HTTPS, TLS, keys and certificates](notes/02-https-tls-keys-certificates.md) | Section 3 | 1:01:38 |
| 03 | [When do you use threads?](notes/03-when-to-use-threads.md) | Section 5 | 1:40 |
| 04 | [WebSocket proxying](notes/04-websocket-proxying.md) | Section 6 | 23:21 |
| 05 | [How I design software](notes/05-how-i-design-software.md) | Section 7 | 5:25 |
| 06 | [Request journey — overview](notes/06-request-journey-overview.md) | Section 8 | 4:51 |
| 07 | [Request journey — syscalls](notes/07-request-journey-syscalls.md) | Section 8 | 12:20 |
| 08 | [JWT — pros and cons](notes/08-jwt-pros-and-cons.md) | Section 8 | 56:37 |
| 09 | [SELECT COUNT and performance](notes/09-select-count-performance.md) | Section 8 | 20:15 |
| 10 | [Kernel-managed connections](notes/10-kernel-managed-connections.md) | Section 8 | 4:55 |
| 11 | [Running out of TCP ports](notes/11-running-out-of-tcp-ports.md) | Section 8 | 18:32 |
| 12 | [Postgres failure caused by a Cisco router](notes/12-postgres-cisco-tcp-failure.md) | Section 8 | 1:39 |
| 13 | [OWASP secure backend](notes/13-owasp-secure-backend.md) | Section 8 | 27:47 |
| 14 | [HTTP graceful shutdown](notes/14-http-graceful-shutdown.md) | Section 8 | 25:05 |

See [notes/README.md](notes/README.md) for the section-by-section status and the original checklist.

## Labs

Start with [code/README.md](code/README.md) for requirements and the full map. Quick start:

```bash
cd code
npm run journey          # raw TCP + HTTP by hand
npm run http             # routing/serialization
./03-https-tls/generate-cert.sh && npm run https
npm run jwt              # JWT sign/verify
npm run threads:worker   # worker threads vs event loop
npm run websocket        # raw WebSocket frames
npm run ports            # ephemeral ports + TIME_WAIT
npm run owasp            # security controls
npm run shutdown         # graceful drain
npm run polling:short    # realtime patterns
```

| Lab | Concept | Note |
|---|---|---|
| [01 request journey](code/01-request-journey/) | sockets, HTTP bytes, kernel accept | 06, 07 |
| [02 HTTP routing](code/02-http-routing/) | routing, JSON, validation | 01, 05 |
| [03 HTTPS/TLS](code/03-https-tls/) | handshake, certs, TLS 1.2/1.3 | 02 |
| [04 JWT](code/04-jwt-auth/) | signing, verification, attacks | 08 |
| [05 threads](code/05-threads/) | event loop, workers, processes | 03 |
| [06 WebSocket](code/06-websocket/) | upgrade, frames, masking | 04 |
| [07 TCP ports](code/07-tcp-ports/) | 5-tuples, TIME_WAIT, pooling | 11 |
| [08 PostgreSQL COUNT](code/08-postgres-count/) | MVCC, estimates, counters | 09 |
| [09 OWASP](code/09-owasp/) | headers, validation, CSRF | 13 |
| [10 graceful shutdown](code/10-graceful-shutdown/) | drain, deadlines, keep-alive | 14 |
| [11 realtime patterns](code/11-realtime-patterns/) | short/long polling, SSE | 01, 04 |

## The big picture

```mermaid
flowchart LR
    A[Client: serialize request] --> B[DNS + TCP + TLS]
    B --> C[Proxy / load balancer]
    C --> D[Kernel: SYN queue -> accept queue]
    D --> E[Process: event loop / threads]
    E --> F[Routing + validation + auth]
    F --> G[Service / cache / database]
    G --> H[Serialize response]
    H --> I[Client]
```

Every note and lab in this folder maps to a box in that diagram. If you can explain the path end to end — including what the kernel does before your code runs — you have the core of the course.

## Official resources

- **Course source code:** <https://github.com/hnasr/backend-course-code>
- **Instructor GitHub:** <https://github.com/hnasr>
- **Instructor YouTube:** <https://www.youtube.com/@hnasr>
- **High Performance Browser Networking (free):** <https://hpbn.co/>
- **Operating Systems: Three Easy Pieces (free):** <https://pages.cs.wisc.edu/~remzi/OSTEP/>
- **Beej's Guide to Network Programming:** <https://beej.us/guide/bgnet/>

## A note on the notes

These notes are **original study companions**, not transcripts or copied course material. They were written to fill the 14 missing lectures and are meant to be read alongside the course. The instructor's official code is linked, not republished; the labs here reimplement the concepts in small, self-contained examples.

> The `8 - Bonus Topics` label comes from the original local checklist; the official section name may differ. The lecture titles and durations are from the official course listing.
