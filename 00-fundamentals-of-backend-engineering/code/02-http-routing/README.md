# 02 — HTTP routing, serialization, validation

**My prediction** — I POST `null` with a JSON content type. Does JSON.parse throw? What should my books handler do next?

<details><summary>Check my reasoning</summary>

Parsing succeeds and produces null. Trying to read body.title would throw. I reject the shape with 400 first. I separate four checks in my head — allowed media type, byte budget, valid JSON and the fields a book needs.

</details>

I compare `null`, `{}`, a complete book and the same book as plain text. I predict the status and which line in [the reader](../read-json.js) or [the handler](server.js) makes the decision. Then I trace a partial PATCH with a missing year.

## Concept

A backend framework is mostly a router plus a request/response wrapper. This lab builds the same pieces with `node:http`:

- **Routing:** map `METHOD + path pattern` to a handler.
- **Path parameters:** `/api/books/:id` captures `id`.
- **Query parameters:** `?author=martin&limit=10`.
- **Serialization:** JavaScript object → JSON bytes, with `Content-Type` and `Content-Length`.
- **Deserialization:** request body bytes → JSON, with a size limit.
- **Validation:** reject bad input before it reaches the "database".
- **Status codes:** `201` + `Location` for create, `200` for delete (with the removed object), `404`, `405`, `415`, `413`.
- **Observability:** one structured log line per request with a request ID and duration.

## Run it

```bash
cd 00-fundamentals-of-backend-engineering/code
npm run http
```

```bash
curl -s localhost:8080/health | jq
curl -s localhost:8080/api/books | jq
curl -s 'localhost:8080/api/books?author=martin&limit=1' | jq

curl -s -X POST localhost:8080/api/books \
  -H 'content-type: application/json' \
  -d '{"title":"Designing Data-Intensive Applications","author":"Martin Kleppmann","year":2017}' | jq

curl -s -X PATCH localhost:8080/api/books/4 \
  -H 'content-type: application/json' \
  -d '{"year":2018}' | jq

curl -s -X DELETE localhost:8080/api/books/4 | jq
```

The hardcoded `4` assumes a fresh lab. I run the POST with `curl -i` and follow the returned `Location` when I already created books. POST and PATCH require JSON here. [read-json.js](../read-json.js) caps input at the route's byte limit, then requires an object. Each handler checks its own fields.

I try the failure paths too.

```bash
curl -i -X POST localhost:8080/api/books -H 'content-type: text/plain' -d 'nope'
curl -i localhost:8080/api/books/999
curl -i 'localhost:8080/api/books?limit=oops'
curl -i localhost:8080/api/books -H 'content-type: application/json' -d 'null'
curl -i -X PUT localhost:8080/api/books
```

## What to observe

- The `405` response includes an `Allow` header.
- `POST` returns `201` and a `Location` header.
- Unknown JSON fields are ignored; missing required fields produce a `400` with a field-specific message.
- The server log shows one JSON line per request with `requestId`, `status`, and `durationMs`.

## Production gaps

This lab deliberately stops short of production concerns:

- No authentication/authorization.
- No persistent database.
- No rate limiting.
- No HTTPS (see lab 03).
- No schema validation library (Zod, Joi, JSON Schema).
- No compression or caching.
- In-memory data disappears on restart.

## Questions

1. Why is `Content-Length` important for keep-alive?
2. When would you return `422` instead of `400`?
3. Why should validation happen at the edge *and* again near the database?
4. What is the difference between `PUT` and `PATCH`?

## Going further

- [MDN — HTTP request methods](https://developer.mozilla.org/en-US/docs/Web/HTTP/Methods)
- [MDN — HTTP response status codes](https://developer.mozilla.org/en-US/docs/Web/HTTP/Status)
- [RFC 9110 — HTTP semantics](https://www.rfc-editor.org/rfc/rfc9110)
- Matching notes: [Course notes](../../notes/01-course-notes.md), [How I design software](../../notes/05-how-i-design-software.md)
