-- R med M4 Slice 1: Multi-user custom RSS subscriptions with URL-deduplicated shared crawling.
-- Preserves global collection_source integrity: viewers never mutate shared/admin sources directly.

ALTER TABLE collection_source
  ADD COLUMN IF NOT EXISTS user_managed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS normalized_feed_url TEXT;

-- Safely backfill normalized_feed_url for existing non-archived feed sources without failing on legacy duplicates.
WITH ranked AS (
  SELECT
    id,
    LOWER(REGEXP_REPLACE(SPLIT_PART(target->>'url', '#', 1), '/+$', '')) AS norm_url,
    ROW_NUMBER() OVER (
      PARTITION BY LOWER(REGEXP_REPLACE(SPLIT_PART(target->>'url', '#', 1), '/+$', ''))
      ORDER BY created_at ASC, id ASC
    ) AS rn
  FROM collection_source
  WHERE primary_provider = 'feed'
    AND normalized_feed_url IS NULL
    AND target ? 'url'
    AND NULLIF(TRIM(target->>'url'), '') IS NOT NULL
    AND state <> 'archived'
)
UPDATE collection_source cs
SET normalized_feed_url = r.norm_url
FROM ranked r
WHERE cs.id = r.id
  AND r.rn = 1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_collection_source_normalized_feed_url
  ON collection_source (normalized_feed_url)
  WHERE normalized_feed_url IS NOT NULL
    AND primary_provider = 'feed'
    AND state <> 'archived';

CREATE TABLE IF NOT EXISTS user_source_subscription (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  collection_source_id UUID NOT NULL REFERENCES collection_source(id) ON DELETE CASCADE,
  custom_label TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, collection_source_id)
);

CREATE INDEX IF NOT EXISTS idx_user_source_subscription_user
  ON user_source_subscription (user_id, created_at DESC, id);

CREATE INDEX IF NOT EXISTS idx_user_source_subscription_source
  ON user_source_subscription (collection_source_id);
