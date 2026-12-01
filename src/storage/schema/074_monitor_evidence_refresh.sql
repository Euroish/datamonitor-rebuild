ALTER TABLE collection_source
  ADD COLUMN evidence_revision BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN discovery_revision BIGINT NOT NULL DEFAULT 0;

ALTER TABLE intel_monitor
  ADD COLUMN rollup_input JSONB,
  ADD COLUMN rollup_owner_role TEXT,
  ADD COLUMN rollup_snapshot_at TIMESTAMPTZ,
  ADD COLUMN rollup_start_at TIMESTAMPTZ,
  ADD COLUMN rollup_6h_start_at TIMESTAMPTZ,
  ADD COLUMN rollup_refreshed_at TIMESTAMPTZ;

ALTER TABLE intel_rollup_bucket
  ALTER COLUMN avg_engagement_rate TYPE DOUBLE PRECISION,
  ADD COLUMN score_sample_size INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN comments_sample_size INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN views_sample_size INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN likes_sample_size INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN engagement_sample_size INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN engagement_rate_sample_size INTEGER NOT NULL DEFAULT 0;

ALTER TABLE intel_monitor_source
  ADD COLUMN hydration_revision BIGINT NOT NULL DEFAULT 0;

CREATE INDEX idx_source_hydration_unresolved_post
  ON source_collection_job ((request_json->>'postId'))
  WHERE operation='hydrate' AND (status IN ('queued','running','retrying')
    OR provider_state->>'phase' IN ('starting','unknown','running','reading'));

CREATE INDEX idx_source_staged_hydration_unresolved_posts
  ON source_collection_job USING gin ((checkpoint->'postIds'))
  WHERE provider='kaix' AND purpose='collect' AND checkpoint->>'phase'='hydrate_comments'
    AND (status IN ('queued','running','retrying')
      OR provider_state->>'phase' IN ('starting','unknown','running','reading'));
