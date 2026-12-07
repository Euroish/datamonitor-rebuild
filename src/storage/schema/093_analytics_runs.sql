ALTER TABLE intel_research_task
  DROP CONSTRAINT research_task_type,
  DROP CONSTRAINT intel_research_task_status_check,
  DROP CONSTRAINT research_task_scope_kind,
  DROP CONSTRAINT research_task_subject,
  ADD CONSTRAINT research_task_type CHECK(task_type IN ('discovery','sentiment','topic_modeling','analysis','cpu_job')),
  ADD CONSTRAINT intel_research_task_status_check CHECK(status IN ('queued','running','succeeded','partial','failed','cancelled')),
  ADD CONSTRAINT research_task_scope_kind CHECK(scope_kind IN ('project','monitor','adhoc','internal')),
  ADD CONSTRAINT research_task_subject CHECK(
    (scope_kind='project' AND project_id IS NOT NULL AND monitor_id IS NULL AND adhoc_owner_id IS NULL)
    OR (scope_kind='monitor' AND monitor_id IS NOT NULL AND project_id IS NULL AND adhoc_owner_id IS NULL)
    OR (scope_kind='adhoc' AND adhoc_owner_id IS NOT NULL AND project_id IS NULL AND monitor_id IS NULL)
    OR (scope_kind='internal' AND task_type='cpu_job' AND project_id IS NULL AND monitor_id IS NULL AND adhoc_owner_id IS NULL));
ALTER TABLE intel_research_analysis_result
  DROP CONSTRAINT intel_research_analysis_result_kind_check,
  DROP CONSTRAINT intel_research_analysis_result_check,
  ADD COLUMN task_id uuid REFERENCES intel_research_task(id) ON DELETE CASCADE,
  ADD COLUMN module_key text,
  ADD CONSTRAINT research_result_kind CHECK(kind IN ('discovery','mention_matrix','trends','facets','topics','sentiment','pain_points','comparison','evidence')),
  ADD CONSTRAINT research_result_subject CHECK (
    (task_id IS NOT NULL AND slot IS NULL AND project_id IS NULL AND monitor_id IS NULL)
    OR (task_id IS NULL AND ((project_id IS NULL) <> (monitor_id IS NULL))));
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_research_module_cache ON intel_research_analysis_result(owner_user_id,module_key,expires_at) WHERE task_id IS NOT NULL;
