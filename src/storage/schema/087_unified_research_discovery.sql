-- Keep one task/result lifecycle for stock queries and confirmed collection batches.
ALTER TABLE intel_research_task
  DROP CONSTRAINT intel_research_task_task_type_check,
  DROP CONSTRAINT intel_research_task_scope_kind_check,
  DROP CONSTRAINT research_task_subject,
  ADD COLUMN adhoc_owner_id UUID REFERENCES app_user(id) ON DELETE CASCADE,
  ADD COLUMN after_collection_job_id UUID REFERENCES source_collection_job(id) ON DELETE SET NULL,
  ADD COLUMN dependencies_json JSONB,
  ADD CONSTRAINT research_task_type CHECK (task_type IN ('sentiment','topic_modeling','discovery')),
  ADD CONSTRAINT research_task_scope_kind CHECK (scope_kind IN ('project','monitor','adhoc')),
  ADD CONSTRAINT research_task_subject CHECK (
    (scope_kind='project' AND project_id IS NOT NULL AND monitor_id IS NULL AND adhoc_owner_id IS NULL)
    OR (scope_kind='monitor' AND monitor_id IS NOT NULL AND project_id IS NULL AND adhoc_owner_id IS NULL)
    OR (scope_kind='adhoc' AND adhoc_owner_id IS NOT NULL AND project_id IS NULL AND monitor_id IS NULL)
  ),
  ADD CONSTRAINT research_task_collection_scope CHECK (after_collection_job_id IS NULL OR scope_kind='adhoc');

ALTER TABLE intel_research_task_item ADD COLUMN findings_json JSONB;

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_research_task_adhoc_created
  ON intel_research_task(adhoc_owner_id,created_at DESC) WHERE adhoc_owner_id IS NOT NULL;
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX idx_research_task_adhoc_request_key
  ON intel_research_task(adhoc_owner_id,created_by_user_id,idempotency_key)
  WHERE adhoc_owner_id IS NOT NULL AND idempotency_key IS NOT NULL;
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_research_task_adhoc_active
  ON intel_research_task(adhoc_owner_id) WHERE adhoc_owner_id IS NOT NULL AND status IN ('queued','running');
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_research_task_collection_job
  ON intel_research_task(after_collection_job_id) WHERE after_collection_job_id IS NOT NULL;
