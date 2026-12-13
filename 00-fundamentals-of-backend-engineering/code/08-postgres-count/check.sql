-- Check the maintained totals against an independent grouping.
SET search_path = count_lab;
CREATE FUNCTION pg_temp.check_totals() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM (SELECT author_id, count(*) AS n FROM posts GROUP BY author_id) p
    FULL JOIN post_counts c USING (author_id)
    WHERE coalesce(p.n, 0) <> coalesce(c.total, 0)
  ) THEN RAISE EXCEPTION 'A stored count differs from the posts'; END IF;
END;
$$;
BEGIN;
SELECT pg_temp.check_totals();

-- A global tally alone misses this bug.
UPDATE posts SET author_id = 3 WHERE id = 1;
SELECT c.author_id, c.total AS stored, count(p.id) AS actual, m.total AS before_refresh
FROM post_counts c LEFT JOIN posts p USING (author_id)
JOIN post_counts_mv m USING (author_id)
WHERE c.author_id IN (2, 3)
GROUP BY c.author_id, c.total, m.total ORDER BY c.author_id;
DO $$
BEGIN
  IF (SELECT array_agg(total ORDER BY author_id) FROM post_counts WHERE author_id IN (2, 3))
     IS DISTINCT FROM ARRAY[199, 201]::bigint[] THEN
    RAISE EXCEPTION 'Expected author 2 to lose one post and author 3 to gain one';
  END IF;
END;
$$;
SELECT pg_temp.check_totals();

SAVEPOINT trial;
INSERT INTO posts (id, author_id, title, body) VALUES (-1, 5001, 'trial', 'test');
SELECT pg_temp.check_totals();
UPDATE posts SET author_id = author_id WHERE id = -1;
SELECT pg_temp.check_totals();
DELETE FROM posts WHERE id = -1;
SELECT pg_temp.check_totals();
ROLLBACK TO trial;
SELECT pg_temp.check_totals();
REFRESH MATERIALIZED VIEW post_counts_mv;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM post_counts_mv m FULL JOIN post_counts c USING (author_id)
    WHERE m.total IS DISTINCT FROM c.total
  ) THEN RAISE EXCEPTION 'Refresh did not pick up the move'; END IF;
END;
$$;
ROLLBACK;
SELECT pg_temp.check_totals();
