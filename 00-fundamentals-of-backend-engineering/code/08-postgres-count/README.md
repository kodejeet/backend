# 08 — `SELECT COUNT(*)` and backend performance

**My prediction** — I move one post from author 2 to author 3. My global count is still 200,000 and the sum of all saved counters is also 200,000. Have I proved the counters are correct?

<details><summary>Check my reasoning</summary>

The pair 200 and 200 has the same sum as 199 and 201. A global sum misses a redistribution bug. I group the source rows by author and compare each group with the saved count, including an author whose last post disappeared.

</details>

I predict the result of moving that same post back. Then I read the two independent branches in [the trigger](queries.sql) and the comparison in [the test](check.sql). Which other change would leave the global sum alone?

## I want the total next to each author's name

I could calculate it from the posts each time I open the page. A second idea is to save a number per author. The number is easy to read. Now every way a post changes hands matters.

From `code/`, as my ordinary user with PostgreSQL server tools installed, I run

```bash
bash 08-postgres-count/run.sh
# If I have multiple versions, I can pick one explicitly
PGBIN=/usr/lib/postgresql/16/bin bash 08-postgres-count/run.sh
```

[run.sh](run.sh) starts its own temporary cluster under `/tmp` with a private Unix socket and TCP disabled. It checks the data directory, runs the SQL with errors fatal, tests a second reset, stops the cluster and removes the temporary data. It needs `pg_config` or `PGBIN` pointing to the directory with `initdb`, `pg_ctl`, `createdb` and `psql`. I keep the reset script inside this disposable environment.

## I trace one post

[seed.sql](seed.sql) creates 200,000 posts. I work out the first author's ID by hand. For row 1, `(1 % 1000) + 1` gives 2. Each of the 1,000 authors starts with 200 posts.

```sql
UPDATE posts SET author_id = 3 WHERE id = 1;
```

| What I read in that transaction | Author 2 | Author 3 |
|---|---:|---:|
| Group the actual posts | 199 | 201 |
| Old trigger that only saw inserts and deletes | 200 | 200 |
| Fixed trigger | 199 | 201 |
| Materialized view before refresh | 200 | 200 |

The old trigger and the materialized view give exactly the same answer here for different reasons. The view is a snapshot. The trigger promised to keep up with writes and missed one.

In [queries.sql](queries.sql) I follow `OLD.author_id` down one branch and `NEW.author_id` down the next. If I wrote `ELSIF` between those branches, only the departure would happen on a move. Listing `author_id` in the update can fire the trigger even if the value stays the same, so it checks equality too. [PostgreSQL trigger rules](https://www.postgresql.org/docs/current/sql-createtrigger.html)

[check.sql](check.sql) recomputes every group, including authors present on only one side. It inserts a new author's only post, edits it, deletes it, refreshes the view and checks rollback. I treat a missing group and zero posts as equivalent. A per-row trigger doesn't cover `TRUNCATE`. I'd need a separate reset rule for that.

## Which read am I paying for?

- For an exact count I need the rows visible to my transaction. My filtered plan visited 200 matches for author 42. The counter lookup returned one row. I look for `actual rows`, `loops`, `Buffers` and any `Heap Fetches`, since plans depend on the data and machine. [How to read EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html)
- The index on `post_counts` makes one author's total cheap to find. Moving a post now updates two counters. Concurrent writes by a popular author can queue behind the same row. The backfill here pauses writers, which costs time on a busy table.
- I use `reltuples` as an estimate for the table. If I need a fresh total for a particular author, that estimate answers the wrong question.
- If the screen only needs a Next button, I can fetch 21 rows for a page of 20. In my run the index below `OFFSET 100000 LIMIT 20` produced 100,020 rows. The indexed `id > 100000` version produced 20. That comparison relies on consecutive IDs. After deletions I carry the actual last ID I displayed.

**My next experiment** — I delete a post from the first page between requests. With IDs 1–20 already displayed and ID 1 gone, which record would `OFFSET 20` skip? I draw the new first 20 before I open the answer.

<details><summary>Walk the cursor</summary>

The new first page is 2–21. Skipping 20 rows starts me at 22. Asking for `id > 20` starts me at 21. With a nonunique sort key like a timestamp I need a tie breaker such as the ID.

</details>

## Going further

- Matching note: [SELECT COUNT and backend performance](../../notes/09-select-count-performance.md)
- [PostgreSQL — COUNT(*) performance](https://wiki.postgresql.org/wiki/Count_estimate)
- [PostgreSQL — EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html)
- [PostgreSQL — MVCC](https://www.postgresql.org/docs/current/mvcc-intro.html)
- [Use the Index, Luke — Pagination](https://use-the-index-luke.com/no-offset)
