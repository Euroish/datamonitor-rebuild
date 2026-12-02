-- Research execution is local and replayable, but only the current lease may publish.
ALTER TABLE intel_research_task
  ADD COLUMN execution_user_id UUID REFERENCES app_user(id) ON DELETE SET NULL,
  ADD COLUMN execution_session_id UUID,
  ADD COLUMN execution_role TEXT CHECK (execution_role IN ('owner', 'admin', 'viewer')),
  ADD COLUMN lease_token UUID,
  ADD COLUMN lease_until TIMESTAMPTZ,
  ADD COLUMN idempotency_key TEXT,
  ADD COLUMN request_hash TEXT;

-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX idx_research_task_request_key
  ON intel_research_task(project_id, created_by_user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
