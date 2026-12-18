-- Explicit monitor-owned purchase approval; receipts retain their lifetime ceiling.
ALTER TABLE intel_monitor ADD COLUMN schedule_purchase_batch_id uuid REFERENCES source_purchase_batch(id),
  ADD COLUMN automatic_authorized boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX idx_monitor_bound_source_owner ON intel_monitor(owner_user_id,(config->>'sourceId'))
  WHERE config ? 'sourceId';
ALTER TABLE intel_monitor_source ADD COLUMN authorization_scope jsonb;
ALTER TABLE intel_precompute_scope ADD COLUMN analysis_data_revision bigint;
-- Polling reads a handful of indexed job summaries, never content or observations.
CREATE INDEX idx_scheduled_job_sync ON source_collection_job(collection_source_id,created_at DESC,id DESC)
  WHERE purpose='scheduled' AND operation='radar';
CREATE INDEX idx_scheduled_job_success ON source_collection_job(collection_source_id,finished_at DESC,id DESC)
  WHERE purpose='scheduled' AND operation='radar' AND status='succeeded';
CREATE INDEX idx_scheduled_job_inserted ON source_collection_job(collection_source_id,finished_at DESC,id DESC)
  WHERE purpose='scheduled' AND operation='radar' AND records_inserted>0;
CREATE INDEX idx_scheduled_job_revised ON source_collection_job(collection_source_id,finished_at DESC,id DESC)
  WHERE purpose='scheduled' AND operation='radar' AND records_updated>0;
