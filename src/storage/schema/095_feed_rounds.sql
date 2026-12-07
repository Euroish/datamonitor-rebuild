ALTER TABLE collection_source ADD COLUMN reader_policy text NOT NULL DEFAULT 'primary'
  CHECK (reader_policy IN ('primary','updates','catalog','links','media'));
UPDATE collection_source SET reader_policy=CASE
  WHEN feed_lane='release' AND (target->>'url' ~* '(github\.com/.+/releases|releases\.|/releases(?:\.|/|$))') THEN 'updates'
  WHEN target->>'url' ~* '(arxiv\.org|huggingface\.co/(api/daily_papers|papers))' OR target->>'query'='huggingface-papers' THEN 'catalog'
  WHEN target->>'query'='github-trending' OR label='GitHub Trending' THEN 'catalog'
  WHEN target->>'query'='hackernews' OR target->>'url' ~* '(lobste\\.rs|news\\.ycombinator\\.com)' THEN 'links'
  WHEN target->>'url' ~* 'changelog\\.cloudflare\\.com' OR label='Cloudflare Changelog' THEN 'updates'
  WHEN target->>'query'='bilibili-hot-video' OR target->>'url' ~* '(youtube\\.com|youtu\\.be)' THEN 'media'
  ELSE 'primary' END;
UPDATE collection_source SET feed_lane='news' WHERE feed_lane='release' AND reader_policy='primary';
CREATE TABLE feed_user_round (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  scope_hash text NOT NULL,
  seed text NOT NULL,
  as_of timestamptz NOT NULL,
  rank_version text NOT NULL,
  picks jsonb NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '30 minutes'
);
CREATE INDEX feed_user_round_expiry_idx ON feed_user_round(expires_at);
CREATE INDEX feed_user_round_owner_idx ON feed_user_round(user_id,as_of);
