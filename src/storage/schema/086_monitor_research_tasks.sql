-- Reuse the durable research lifecycle for monitors without creating projects.
ALTER TABLE intel_research_task
  ALTER COLUMN project_id DROP NOT NULL,
  ADD COLUMN scope_kind TEXT NOT NULL DEFAULT 'project'
    CHECK (scope_kind IN ('project', 'monitor')),
  ADD COLUMN monitor_id UUID REFERENCES intel_monitor(id) ON DELETE CASCADE,
  ADD CONSTRAINT research_task_subject CHECK (
    (scope_kind = 'project' AND project_id IS NOT NULL AND monitor_id IS NULL)
    OR (scope_kind = 'monitor' AND monitor_id IS NOT NULL AND project_id IS NULL)
  );

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_research_task_monitor_created
  ON intel_research_task(monitor_id, created_at DESC)
  WHERE monitor_id IS NOT NULL;

-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX idx_research_task_monitor_request_key
  ON intel_research_task(monitor_id, created_by_user_id, idempotency_key)
  WHERE monitor_id IS NOT NULL AND idempotency_key IS NOT NULL;
