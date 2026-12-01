-- Retire the industry-specific catalog after its offline export.
-- Applied migrations remain immutable; shared content and collection facts remain intact.
BEGIN;

DROP TABLE
  ai_auto_publish_audit,
  ai_benchmark_entry,
  ai_benchmark_snapshot,
  ai_event_reference,
  ai_event_candidate,
  ai_release_event,
  ai_history_backfill_run,
  ai_history_import_run,
  ai_llm_extraction_cache,
  ai_model_alias,
  ai_model_spec_observation,
  ai_model,
  ai_ops_alert,
  ai_provider_credential,
  ai_registry_change,
  ai_registry_listing,
  ai_sync_run,
  ai_registry_source,
  ai_vendor_source,
  ai_vendor;

COMMIT;
