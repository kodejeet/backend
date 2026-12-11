# Backend Engineering — Notes, Labs & Exercises

A study repository for backend engineering. It contains:

1. the **original backend exercises** from this repo, reorganised and cleaned up;
2. a **folder-by-folder companion** to Hussein Nasser's **Fundamentals of Backend Engineering** course — notes and runnable labs.

Everything here is source, notes, and small self-contained examples. Unrelated full projects (blog, URL shortener, chat, API testing, GraphQL, MySQL signup, FE–BE demos) are **not** copied into this repo; they live in their own repositories.

## Repository map

```
.
├── 00-fundamentals-of-backend-engineering/
│   ├── notes/     14 lecture companions
│   ├── code/      11 runnable labs
│   ├── capstones/ systems built from scratch, tested and benchmarked
│   └── configs/   nginx, HAProxy, Envoy examples
├── 01-http-basics/     raw Node HTTP, routing, Express, mock REST API
└── 02-express-mvc/     Express + MongoDB MVC users API
```

## The course companion

[`00-fundamentals-of-backend-engineering`](00-fundamentals-of-backend-engineering/) follows the course section by section:

- **14 notes** for the lectures missing from my local copy — mental models, diagrams, commands, and links. They are companions, not transcripts.
- **11 labs** built with zero dependencies (Node built-ins only) for ideas that are hard to learn by reading: raw TCP/HTTP, TLS, JWT, worker threads, WebSocket frames, ephemeral ports, PostgreSQL `COUNT(*)`, OWASP controls, graceful shutdown, and realtime patterns.
- **Capstones** that go beyond the lecture-sized labs: build the system, write conformance tests, benchmark it, break it, and explain the result. Completed: an [HTTP/1.1 server](00-fundamentals-of-backend-engineering/capstones/01-http-server/) and an [L7 reverse proxy](00-fundamentals-of-backend-engineering/capstones/02-reverse-proxy/), both in Node and Go, each with a benchmark and a failure drill.
- **Proxy/TLS configs** for nginx, HAProxy, and Envoy.

Start with the [course README](00-fundamentals-of-backend-engineering/README.md) or the [notes index](00-fundamentals-of-backend-engineering/notes/README.md).

```bash
cd 00-fundamentals-of-backend-engineering/code
npm run journey          # raw TCP + HTTP by hand
npm run http             # routing/serialization
npm run jwt              # JWT sign/verify
npm run threads:worker
npm run websocket
npm run ports
npm run owasp
npm run shutdown
```

The labs require Node.js 18+ and nothing else. The PostgreSQL and proxy labs also use Docker/`psql` and nginx/HAProxy/Envoy, as noted in their READMEs.

## Original exercises

- [`01-http-basics`](01-http-basics/) — blocking vs non-blocking code, a raw `node:http` server, raw routing, Express basics, and a file-backed mock REST API.
- [`02-express-mvc`](02-express-mvc/) — the original Express/MongoDB MVC users API, reorganised with env-based config, validation, a central error handler, request logging, and a small authentication demo.

Each folder has its own README with setup, commands, and deliberate gaps.

## Recommended path

1. **HTTP and the event loop** → [`01-http-basics`](01-http-basics/)
2. **The request journey, by hand** → [`00…/code/01-request-journey`](00-fundamentals-of-backend-engineering/code/01-request-journey/)
3. **Routing, JSON, validation** → [`00…/code/02-http-routing`](00-fundamentals-of-backend-engineering/code/02-http-routing/)
4. **Express and MVC** → [`02-express-mvc`](02-express-mvc/)
5. **TLS, JWT, OWASP** → [`03-https-tls`](00-fundamentals-of-backend-engineering/code/03-https-tls/), [`04-jwt-auth`](00-fundamentals-of-backend-engineering/code/04-jwt-auth/), [`09-owasp`](00-fundamentals-of-backend-engineering/code/09-owasp/)
6. **Databases** → [`08-postgres-count`](00-fundamentals-of-backend-engineering/code/08-postgres-count/), [`02-express-mvc`](02-express-mvc/)
7. **Realtime and operations** → [`06-websocket`](00-fundamentals-of-backend-engineering/code/06-websocket/), [`11-realtime-patterns`](00-fundamentals-of-backend-engineering/code/11-realtime-patterns/), [`10-graceful-shutdown`](00-fundamentals-of-backend-engineering/code/10-graceful-shutdown/)
8. **Build the systems for real** → [`capstones/01-http-server`](00-fundamentals-of-backend-engineering/capstones/01-http-server/) (Node + Go), then the rest of the [capstone ladder](00-fundamentals-of-backend-engineering/capstones/README.md)

## Running an exercise

```bash
cd <folder>
npm install
cp .env.example .env        # when the folder has one; edit the values
npm start
```

- MongoDB: `02-express-mvc` (see its README)
- PostgreSQL: the `08-postgres-count` lab
- Everything else runs with Node only

## Conventions

- **Source only.** `node_modules`, build output, logs, editor files, and generated certificates are ignored.
- **Secrets stay out of git.** Credentials are read from the environment. `.env` is ignored; `.env.example` documents the variables.
- **Lockfiles are committed** where they exist so installs are reproducible.
- **Learning code is labelled.** Comments call out shortcuts, deliberate gaps, and what production would need instead.
- **Each folder stands alone.** You can copy it out of the repo and run it.

## A note on security

This is a learning repository. Some examples deliberately show insecure patterns so they can be compared with the secure versions:

- plaintext credentials in the early auth demo,
- in-memory state,
- permissive CORS,
- self-signed certificates.

The [OWASP notes](00-fundamentals-of-backend-engineering/notes/13-owasp-secure-backend.md) and [OWASP lab](00-fundamentals-of-backend-engineering/code/09-owasp/) explain the fixes. Do not deploy the examples as-is.

## Background

The original version of this repo was a flat collection of HTTP/Express/MVC exercises. Those exercises now live in `01-http-basics` and `02-express-mvc`, with the course companion in `00-fundamentals-of-backend-engineering`.
