-- Schema for the SELECT COUNT lab.
-- Run inside a fresh database:
--   psql "$DATABASE_URL" -f schema.sql

DROP TABLE IF EXISTS posts;

CREATE TABLE posts (
  id          bigserial PRIMARY KEY,
  author_id   integer     NOT NULL,
  title       text        NOT NULL,
  body        text        NOT NULL,
  published   boolean     NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- A secondary index used by the filtered-count examples.
CREATE INDEX posts_author_id_idx ON posts (author_id);
CREATE INDEX posts_created_at_idx ON posts (created_at);

-- A counter table for the "maintain the count" alternative.
DROP TABLE IF EXISTS post_counts;
CREATE TABLE post_counts (
  author_id integer PRIMARY KEY,
  total     bigint  NOT NULL DEFAULT 0
);
