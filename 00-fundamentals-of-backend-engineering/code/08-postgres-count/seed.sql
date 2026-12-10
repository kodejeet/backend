-- Seed 200,000 posts across 1,000 authors.
-- Run after schema.sql:
--   psql "$DATABASE_URL" -f seed.sql

INSERT INTO posts (author_id, title, body, published, created_at)
SELECT
  (g % 1000) + 1,
  'Post ' || g,
  repeat('x', 200) || ' post number ' || g,
  (g % 10) <> 0,
  now() - ((g % 2592000) || ' seconds')::interval
FROM generate_series(1, 200000) AS g;

-- Make the planner statistics accurate before measuring.
ANALYZE posts;

SELECT count(*) AS seeded_rows FROM posts;
