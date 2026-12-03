-- Precompute ECMAScript trim eligibility once, instead of detoasting every research read.
ALTER TABLE content
  ADD COLUMN has_text boolean NOT NULL DEFAULT false,
  ADD COLUMN eligible_text boolean NOT NULL DEFAULT false;

UPDATE content SET
  has_text = COALESCE(title ~ E'[^ \t\n\r\f\013\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]', false)
    OR COALESCE(body_text ~ E'[^ \t\n\r\f\013\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]', false),
  eligible_text = COALESCE(LEFT(title,512) ~ E'[^ \t\n\r\f\013\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]', false)
    OR COALESCE(LEFT(body_text,4000) ~ E'[^ \t\n\r\f\013\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]', false);

CREATE INDEX idx_source_job_active_dispatch ON source_collection_job (collection_source_id, next_run_at, created_at, id)
  WHERE status IN ('queued','running','retrying');
CREATE INDEX idx_source_job_unsettled_provider ON source_collection_job (provider, status, (provider_state->>'phase'))
  WHERE provider_state->>'phase' IN ('starting','unknown','running','reading');
CREATE INDEX idx_source_job_parent ON source_collection_job (parent_job_id) WHERE parent_job_id IS NOT NULL;
CREATE INDEX idx_source_job_fallback ON source_collection_job (fallback_of_job_id) WHERE fallback_of_job_id IS NOT NULL;
DROP INDEX idx_intel_research_task_status;
CREATE INDEX idx_intel_research_task_active ON intel_research_task (created_at, id)
  WHERE status IN ('queued','running');
