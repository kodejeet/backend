-- SELECT COUNT(*) lab.
SET search_path = count_lab;
-- Turn on timing to compare the statements:
\timing on

-- ---------------------------------------------------------------------------
-- 1. Exact count: PostgreSQL must check visibility for every row.
-- ---------------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM posts;

-- With an index-only scan, PostgreSQL can sometimes answer from the index
-- without visiting the heap -- but it still has to check the visibility map.
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM posts WHERE author_id = 42;

-- Look for the scan selected for this substring filter.
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM posts WHERE title LIKE '%12345%';

-- ---------------------------------------------------------------------------
-- 2. The estimate: fast, but not exact.
-- ---------------------------------------------------------------------------
SELECT reltuples::bigint AS estimated_rows
FROM pg_class
WHERE oid = 'count_lab.posts'::regclass;

-- After a large insert/delete, the estimate can be stale until ANALYZE/VACUUM.
-- This is the number many dashboards and planners use.

-- ---------------------------------------------------------------------------
-- 3. Avoid COUNT(*) on the hot path: maintain a counter.
-- ---------------------------------------------------------------------------
-- I pause writers so the backfill and trigger agree when writes resume.
BEGIN;
LOCK TABLE posts IN SHARE ROW EXCLUSIVE MODE;
CREATE OR REPLACE FUNCTION update_post_counts() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, count_lab AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.author_id = NEW.author_id THEN RETURN NULL; END IF;
  END IF;

  -- A move is a departure AND an arrival. Both IFs need to run.
  IF TG_OP IN ('DELETE', 'UPDATE') THEN
    UPDATE post_counts SET total = total - 1 WHERE author_id = OLD.author_id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    INSERT INTO post_counts (author_id, total) VALUES (NEW.author_id, 1)
    ON CONFLICT (author_id) DO UPDATE SET total = post_counts.total + 1;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS posts_count_trigger ON posts;
CREATE TRIGGER posts_count_trigger
AFTER INSERT OR DELETE OR UPDATE OF author_id ON posts
FOR EACH ROW EXECUTE FUNCTION update_post_counts();

DELETE FROM post_counts;
INSERT INTO post_counts (author_id, total)
SELECT author_id, count(*) FROM posts GROUP BY author_id;
COMMIT;

SELECT * FROM post_counts ORDER BY total DESC LIMIT 5;

-- One indexed counter lookup instead of visiting every matching post.
EXPLAIN (ANALYZE, BUFFERS)
SELECT total FROM post_counts WHERE author_id = 42;

-- ---------------------------------------------------------------------------
-- 4. Materialized view: good for periodic aggregates, not real-time.
-- ---------------------------------------------------------------------------
DROP MATERIALIZED VIEW IF EXISTS post_counts_mv;
CREATE MATERIALIZED VIEW post_counts_mv AS
SELECT author_id, count(*) AS total
FROM posts
GROUP BY author_id;

CREATE UNIQUE INDEX post_counts_mv_author_idx ON post_counts_mv (author_id);

SELECT * FROM post_counts_mv ORDER BY total DESC LIMIT 5;

-- REFRESH MATERIALIZED VIEW (non-concurrent locks the view);
-- CONCURRENTLY needs the unique index and is slower but keeps reads available.
-- REFRESH MATERIALIZED VIEW CONCURRENTLY post_counts_mv;

-- ---------------------------------------------------------------------------
-- 5. Pagination: OFFSET gets slower as the page number grows.
-- ---------------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, title FROM posts ORDER BY id LIMIT 20 OFFSET 100000;

-- Compare the actual rows visited for this indexed cursor.
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, title FROM posts WHERE id > 100000 ORDER BY id LIMIT 20;

-- ---------------------------------------------------------------------------
-- 6. Counting distinct values is a different (and often more expensive) job.
-- ---------------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(DISTINCT author_id) FROM posts;

-- Approximate distinct counts need extensions such as HyperLogLog
-- (postgresql-hll) or application-level sketches.
