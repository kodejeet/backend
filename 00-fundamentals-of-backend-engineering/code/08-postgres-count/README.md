# 08 — `SELECT COUNT(*)` and backend performance

## Concept

`COUNT(*)` looks trivial but can be expensive:

- PostgreSQL must respect **MVCC**: a row is visible only if the current transaction snapshot says so. Counting is a scan of visible rows, not a lookup of a stored number.
- With an index-only scan, PostgreSQL can avoid the heap, but it still checks the **visibility map**. A recently written table may have few all-visible pages, forcing heap access.
- `COUNT(*)` and `COUNT(column)` differ: `COUNT(column)` skips `NULL`s; `COUNT(*)` counts rows.
- An exact count on a large, hot table is O(n) work. If a UI needs "about 12k results", use an estimate or a maintained counter.

## Run it

Start a disposable Postgres:

```bash
docker run --rm -d --name count-lab \
  -e POSTGRES_PASSWORD=postgres \
  -p 5432:5432 postgres:16

export DATABASE_URL='postgres://postgres:postgres@localhost:5432/postgres'
```

Create and seed:

```bash
cd 00-fundamentals-of-backend-engineering/code
psql "$DATABASE_URL" -f 08-postgres-count/schema.sql
psql "$DATABASE_URL" -f 08-postgres-count/seed.sql
psql "$DATABASE_URL" -f 08-postgres-count/queries.sql
```

Or open the files in your SQL client and run them one at a time. Read the `EXPLAIN (ANALYZE, BUFFERS)` output, not just the timing.

## What to observe

- `Seq Scan` / `Index Only Scan` nodes, `rows`, `actual time`, `buffers`.
- `Heap Fetches` in an index-only scan: high values mean the visibility map is not keeping up.
- `reltuples` is an estimate from the last `ANALYZE`/`VACUUM`; it can be very wrong after bulk changes.
- The counter table makes reads O(1), but writes now do extra work and need consistency handling.
- `OFFSET 100000` scans and discards 100k rows; keyset pagination does not.

## Alternatives

| Approach | Exact? | Cost | Use when |
|---|---|---|---|
| `COUNT(*)` | Yes | O(n) | Small tables, admin/reporting, correctness matters |
| `reltuples` estimate | No | O(1) | "About N results" UI, query planning |
| Counter table / trigger | Yes | O(1) read, write overhead | High-traffic counters, likes, unread badges |
| Materialized view | Yes (as of refresh) | Refresh cost | Periodic dashboards |
| Approximate sketch (HLL) | No | Small | Unique visitors, huge cardinality |
| Cache the count with a TTL | No (stale) | O(1) | Feeds, dashboards, tolerance for staleness |

## Production notes

- Do not put an exact `COUNT(*)` behind a paginated list on every request.
- If the UI needs a total, compute it asynchronously or maintain a counter.
- Beware of `COUNT(*)` in ORMs that run it for every pagination request.
- For filtered counts, index the filter columns; check `EXPLAIN` before adding indexes.
- Keep statistics fresh (`autovacuum`, `ANALYZE`) so estimates stay useful.
- For huge tables, consider approximate counts or "more results" pagination instead of a total.

## Questions

1. Why can't PostgreSQL store an exact row count in the table header?
2. What is the visibility map, and why does it matter for index-only scans?
3. When is a stale count acceptable? When is it not?
4. What are the consistency risks of a counter table?
5. Why is keyset pagination faster than `OFFSET`?

## Going further

- Matching note: [SELECT COUNT and backend performance](../../notes/09-select-count-performance.md)
- [PostgreSQL — COUNT(*) performance](https://wiki.postgresql.org/wiki/Count_estimate)
- [PostgreSQL — EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html)
- [PostgreSQL — MVCC](https://www.postgresql.org/docs/current/mvcc-intro.html)
- [Use the Index, Luke — Pagination](https://use-the-index-luke.com/no-offset)
