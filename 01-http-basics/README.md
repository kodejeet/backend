# 01 — HTTP basics

The starting point: Node's event loop, raw HTTP servers, Express, and a mock REST API. These files are intentionally small and were written while learning; comments point out what each one demonstrates.

## Files

| File | What it shows |
|---|---|
| `01-blocking-vs-nonblocking.js` | sync `fs.readFileSync` vs async `fs.readFile`, and why blocking the event loop hurts |
| `02-raw-http-server.js` | `node:http` with a manual `switch` router, query parsing, logging |
| `03-express-basics.js` | the same idea in Express: routes and `req.query` |
| `04-rest-api-mock.js` | REST routes (`GET/POST/PATCH/DELETE`) backed by a JSON file |
| `05-express-server.js` | the smallest possible Express server |
| `06-raw-http-routing.js` | raw `node:http` routing with `url.parse` and a log file |

## Run

```bash
cd 01-http-basics
npm install

npm run blocking       # no dependencies needed
npm run raw-http       # http://localhost:8000
npm run express        # http://localhost:8000
npm run express-server # http://localhost:3000
npm run rest-mock      # http://localhost:1111
npm run raw-routing    # http://localhost:8000
```

The REST mock uses `MOCK_DATA.json` as its "database". Changes persist to that file, so you can reset it with `git checkout -- MOCK_DATA.json`.

```bash
curl -s localhost:1111/api/users | jq
curl -s localhost:1111/users
curl -s localhost:1111/api/users/1 | jq

curl -s -X POST localhost:1111/api/users \
  -H 'content-type: application/json' \
  -d '{"first_name":"New","last_name":"User","email":"new@example.com"}' | jq

curl -s -X PATCH localhost:1111/api/users/1 \
  -H 'content-type: application/json' \
  -d '{"job_title":"Engineer"}' | jq

curl -i -X DELETE localhost:1111/api/users/1
```

## What to notice

- `01`: the synchronous read blocks everything; the async version lets other callbacks run. Node's event loop is not magic — one slow synchronous call stalls all requests.
- `02`/`06`: HTTP is a text protocol. A route table is a router; `res.end()` writes bytes. `06` also distinguishes `404` from `405` with an `Allow` header.
- `03`/`05`: Express removes the boilerplate but still runs on `node:http`.
- `04`: the API returns JSON, but the storage is a file. That is why `persist()` is synchronous and why concurrent writes would race.

## Exercises

1. Add `GET /api/users?limit=5&offset=5`.
2. Return `404` for an unknown user in `02` and `06`.
3. Add a request logger that records status and duration.
4. Replace the file store in `04` with MongoDB (see `../02-express-mvc`).
5. Add tests with `node:test` and `fetch`.

## Further reading

- [Node.js — The event loop](https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick)
- [Node.js — `http` module](https://nodejs.org/api/http.html)
- [Express — Routing](https://expressjs.com/en/guide/routing.html)
- Matching lab: [raw request journey](../00-fundamentals-of-backend-engineering/code/01-request-journey/)
