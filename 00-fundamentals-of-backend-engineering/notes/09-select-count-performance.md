# SELECT COUNT (*) and Backend Performance

**My prediction** — My list displays 20 posts and a Next button. The exact count takes longer than fetching the posts. What's the smallest extra piece of information the button needs?

<details><summary>Check my reasoning</summary>

I need to know whether row 21 exists. I ask for 21 rows in a stable order, show the first 20 and use the extra row to enable Next. The cursor points at the last row I showed. Using the hidden row's ID with a strict greater-than condition would skip it.

</details>

I make a pretend page of two IDs, 4 and 8, with 15 waiting behind them. I try cursors 8 and 15 in [the keyset query](../code/08-postgres-count/queries.sql). Then I explain which UI change would force me to calculate a total again.

---

## 1. The short version

`SELECT COUNT(*) FROM big_table;` looks innocent. In an MVCC database it often means:

1. Read **every row** (or every index entry).
2. Check **visibility** for each row version.
3. Count the ones visible to your transaction.

That is **O(n)** work, even though the answer is a single number.

```mermaid
flowchart TD
    A["SELECT COUNT(*) FROM users"] --> B{"Planner choice"}
    B --> C["Sequential scan<br/>read all heap pages"]
    B --> D["Index-only scan<br/>read the index"]
    D --> E{"Visibility map<br/>all-visible?"}
    E -- Yes --> F["Fast: no heap fetch"]
    E -- No --> G["Heap fetch per row<br/>→ slow"]
    C --> H["Check MVCC visibility<br/>per row version"]
    F --> H
    G --> H
    H --> I["Return one number"]
```

---

## 2. Why MVCC makes COUNT expensive

Postgres stores multiple versions of a row. A row is visible only if:

- `xmin` committed before your snapshot, and
- `xmax` is not committed (or aborted) as of your snapshot.

The count must evaluate this for every candidate row. Dead tuples and bloat increase the work.

- `COUNT(*)` and `COUNT(1)` are equivalent in Postgres.
- `COUNT(column)` skips `NULL`s. I check the plan before assuming a particular scan.
- `COUNT(DISTINCT column)` is even more expensive (sort/hash).

### See the plan

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM users;
```

Look for:

- `Seq Scan` — reads the whole table.
- `Index Only Scan` — good, but only if the **visibility map** is set.
- `Heap Fetches: N` — high N means the index-only scan is not really avoiding the heap.
- `Buffers: shared hit/read` — how much I/O the query caused.

---

## 3. Exact count vs estimate

### Estimate from statistics (instant)

```sql
SELECT reltuples::bigint AS estimated_rows
FROM pg_class
WHERE relname = 'users';
```

`reltuples` is updated by `VACUUM`, `ANALYZE`, and some DDL. It is **approximate** and can be stale.

### Estimate from `pg_stat_user_tables`

```sql
SELECT n_live_tup, n_dead_tup, last_vacuum, last_autovacuum
FROM pg_stat_user_tables
WHERE relname = 'users';
```

`n_live_tup` is an estimate maintained by the stats collector. Good for dashboards, not for billing.

### Estimate from `EXPLAIN`

```sql
EXPLAIN SELECT * FROM users;
-- Seq Scan on users  (cost=0.00..1234.00 rows=50000 width=...)
```

The `rows=` number is the planner's estimate. You can wrap this in a function (from the PostgreSQL wiki):

```sql
CREATE OR REPLACE FUNCTION count_estimate(query text)
RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  rec record;
  rows integer;
BEGIN
  FOR rec IN EXECUTE 'EXPLAIN ' || query LOOP
    rows := substring(rec."QUERY PLAN" FROM ' rows=([0-9]+)');
    EXIT WHEN rows IS NOT NULL;
  END LOOP;
  RETURN rows;
END;
$$;
```

Usage:

```sql
SELECT count_estimate('SELECT * FROM users WHERE active');
```

This is fast because it never executes the query.

---

## 4. When you need an exact count

### Option A — cache the number

Compute it periodically (or on write) and store it:

```sql
CREATE TABLE counters (
  name  text PRIMARY KEY,
  value bigint NOT NULL DEFAULT 0
);
```

Read:

```sql
SELECT value FROM counters WHERE name = 'users';
```

I look up one key instead of counting every visible user. If I only refresh periodically, the exact count is for the refresh snapshot. An empty `counters` table also has no row for an UPDATE to increment.

### Option B — triggers

I assume an existing `users` table and the empty `counters` table above. I install the trigger and seed the starting total with writers paused. I count all users here. [Lab 08](../code/08-postgres-count/README.md) adds the harder case of a row changing groups.

```sql
BEGIN;
LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO counters (name, value) SELECT 'users', count(*) FROM users;

CREATE OR REPLACE FUNCTION bump_user_count()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE counters SET value = value + 1 WHERE name = 'users';
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE counters SET value = value - 1 WHERE name = 'users';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER users_count_trg
AFTER INSERT OR DELETE ON users
FOR EACH ROW EXECUTE FUNCTION bump_user_count();
COMMIT;
```

**Caveat:** the counter row becomes a hot spot. At high write rates, use **sharded counters** (e.g. 16 rows, sum them on read) or update asynchronously.

```mermaid
flowchart LR
    I["INSERT / DELETE on users"] --> T["Trigger"]
    T --> C["counters table<br/>value = value ± 1"]
    Q["SELECT value FROM counters"] --> R["One key lookup"]
```

### Option C — approximate / probabilistic

- **HyperLogLog** for distinct counts (Redis `PFADD`/`PFCOUNT`).
- **Time-series rollups** for dashboard counts.
- **Sampling** for analytics.

### Option D — don't count at all

- UI: "Showing 1–20 of many" instead of an exact total.
- Pagination: fetch `LIMIT n+1` to know if there is a next page.
- Keyset pagination: no `OFFSET`, no total.

```sql
-- Instead of COUNT + OFFSET
SELECT id, title
FROM posts
WHERE id > $1  -- last ID displayed, bound by the client
ORDER BY id
LIMIT 21;  -- 20 + 1 to detect "has more"
```

---

## 5. Making exact counts faster

### Index-only scans

```sql
CREATE INDEX users_id_idx ON users (id);

VACUUM users;  -- sets all-visible bits in the visibility map

EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM users;
```

If the plan shows `Index Only Scan` with `Heap Fetches: 0`, you're in good shape. After heavy writes, the visibility map is stale and heap fetches return.

### Partial indexes for filtered counts

```sql
CREATE INDEX users_active_idx ON users (id) WHERE active;

SELECT count(*) FROM users WHERE active;
```

The index is smaller and the count touches fewer pages.

### Keep the table healthy

- Autovacuum on, tuned for the table's write rate.
- Monitor `n_dead_tup` and bloat.
- `VACUUM (ANALYZE)` after bulk changes.

### Don't count on every request

Cache the result for a short TTL (e.g. 30–60 s) if the UI can tolerate slight staleness.

---

## 6. Pagination: the hidden COUNT

A classic slow endpoint:

```sql
SELECT count(*) FROM posts WHERE category = 'news';
SELECT * FROM posts WHERE category = 'news' ORDER BY created_at DESC LIMIT 20 OFFSET 200000;
```

Both are expensive:

- `COUNT(*)` scans.
- Large `OFFSET` scans and discards rows.

Better:

```sql
SELECT id, title, created_at
FROM posts
WHERE category = 'news' AND (created_at, id) < ($1, $2)
ORDER BY created_at DESC, id DESC
LIMIT 20;
```

For this example I assume a news table with a `category` column and non-null sort keys. I bind the last displayed timestamp and ID as `$1` and `$2`. A matching index such as `(category, created_at DESC, id DESC)` can let PostgreSQL seek to that position. I check the plan. The tradeoff is that jumping straight to page 4,000 needs a cursor or some other way to locate it. [PostgreSQL explains why skipped rows cost work](https://www.postgresql.org/docs/current/queries-limit.html).

The [lab table](../code/08-postgres-count/schema.sql) uses a simpler ID-only example. It has no category column.

---

## 7. Quick reference

| Need | Best approach |
|---|---|
| Exact count, low write rate | `COUNT(*)` with a covering index + vacuum |
| Exact count, high write rate | Counter table + triggers/sharded counters |
| Dashboard number | `reltuples` / `n_live_tup` estimate |
| "Has more pages?" | `LIMIT n+1` |
| Deep pagination | Keyset pagination |
| Distinct users | HyperLogLog |
| Billing/audit | Exact count from a dedicated ledger, not the main table |

---

## 8. Further reading

- PostgreSQL wiki: Count estimate — <https://wiki.postgresql.org/wiki/Count_estimate>
- Stack Overflow: Fast way to discover the row count of a table in PostgreSQL — <https://stackoverflow.com/questions/7943233/fast-way-to-discover-the-row-count-of-a-table-in-postgresql>
- Use The Index, Luke: No offset — <https://use-the-index-luke.com/no-offset>
- PostgreSQL docs: EXPLAIN — <https://www.postgresql.org/docs/current/sql-explain.html>
- PostgreSQL docs: MVCC — <https://www.postgresql.org/docs/current/mvcc.html>
- PostgreSQL docs: Routine vacuuming — <https://www.postgresql.org/docs/current/routine-vacuuming.html>
- PostgreSQL docs: Monitoring stats — <https://www.postgresql.org/docs/current/monitoring-stats.html>
- PostgreSQL wiki: Performance tuning — <https://wiki.postgresql.org/wiki/Performance_Optimization>
