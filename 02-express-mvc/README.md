# 02 — Express MVC: users API

The first "real" project in this repo: Express routes → controllers → Mongoose model, with middleware for logging and errors.

```
index.js            app setup, DB connection, error handler
routes/user.js      URL -> controller mapping
controllers/user.js request handling + validation
models/user.js      Mongoose schema
middlewares/        access logging
authentication-demo.js  intentionally naive auth example
```

## Run it

```bash
cd 02-express-mvc
npm install
cp .env.example .env        # edit MONGO_URI if needed
npm start
```

You need MongoDB running. Options:

```bash
# Local
mongod --dbpath /tmp/mongo-data

# Or Docker
docker run --rm -d --name mongo -p 27017:27017 mongo:7
```

## API

| Method | Path | Description |
|---|---|---|
| GET | `/health` | liveness |
| GET | `/api/users` | list users |
| GET | `/api/users/:id` | get one user |
| POST | `/api/users` | create a user |
| PATCH | `/api/users/:id` | update allowed fields |
| DELETE | `/api/users/:id` | delete a user |

```bash
curl -s localhost:1111/health | jq

curl -s -X POST localhost:1111/api/users \
  -H 'content-type: application/json' \
  -d '{"first_name":"Ada","last_name":"Lovelace","email":"ada@example.com","gender":"female","job_title":"Engineer"}' | jq

curl -s localhost:1111/api/users | jq

curl -s -X PATCH localhost:1111/api/users/<id> \
  -H 'content-type: application/json' \
  -d '{"job_title":"Principal Engineer"}' | jq

curl -i -X DELETE localhost:1111/api/users/<id>
```

## What changed from the original

- Config comes from environment variables (`PORT`, `MONGO_URI`, `ACCESS_LOG`).
- JSON body parsing added (the original only parsed URL-encoded forms).
- The access log records status and duration, and is written after the response.
- Validation returns the list of missing fields.
- Duplicate emails return `409`, not `500`.
- `PATCH` only accepts known fields and returns the updated document.
- `DELETE` returns `204` and `404` when missing.
- A central error handler prevents stack traces from leaking.
- The user schema lowercases/trims email and validates its shape.

## Authentication demo

`authentication-demo.js` is deliberately insecure: credentials in headers, plaintext comparison, no sessions, no rate limit. Run it to see the "before" picture:

```bash
npm run auth-demo
curl -i 'localhost:3000/health-checkup?kidneyKid=1' -H 'username: anon404' -H 'password: change-me'
```

Then compare with [`../../00-fundamentals-of-backend-engineering/code/04-jwt-auth`](../00-fundamentals-of-backend-engineering/code/04-jwt-auth/) and [`09-owasp`](../00-fundamentals-of-backend-engineering/code/09-owasp/).

## Exercises

1. Add pagination (`?limit=&offset=`) and a total count.
2. Add a unique index migration and handle duplicate keys.
3. Replace the hand-written validation with Zod or Joi.
4. Add request IDs and include them in the access log.
5. Add integration tests with `supertest` and an in-memory MongoDB.
6. Add authentication and make `GET /api/users` admin-only.

## What I would change for production

- Use a service/repository layer instead of putting DB calls in controllers.
- Add authentication/authorization (JWT or sessions) and rate limiting.
- Use a schema validation library and a consistent error format.
- Add graceful shutdown and health/readiness probes.
- Use a real logger with rotation and correlation IDs.
- Add tests, CI, and a migration strategy.

## Further reading

- [Express — Routing](https://expressjs.com/en/guide/routing.html)
- [Express — Error handling](https://expressjs.com/en/guide/error-handling.html)
- [Mongoose — Schemas](https://mongoosejs.com/docs/guide.html)
- [MongoDB — Unique indexes](https://www.mongodb.com/docs/manual/core/index-unique/)
