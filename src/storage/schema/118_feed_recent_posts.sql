BEGIN;

-- Only root posts and articles compete for feed ranking and platform baselines.
-- Include the original timestamps for PostgreSQL's index-only expression scan.
CREATE INDEX idx_content_feed_recent
  ON content (COALESCE(created_at_source, first_seen_at) DESC)
  INCLUDE (id, created_at_source, first_seen_at)
  WHERE availability = 'available' AND kind IN ('post', 'article');

COMMIT;
