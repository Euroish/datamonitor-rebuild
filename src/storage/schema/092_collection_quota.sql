-- Preserve each old value. Ambiguous monitor budgets retain their explicit value.
CREATE TABLE source_quota_migration_manifest (
  migration text NOT NULL, entity_kind text NOT NULL, entity_id text NOT NULL,
  previous_json jsonb NOT NULL, disposition text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(migration,entity_kind,entity_id)
);
INSERT INTO source_quota_migration_manifest(migration,entity_kind,entity_id,previous_json,disposition)
SELECT '092','policy',plan_tier,to_jsonb(p),'new_defaults' FROM plan_collection_policy p
UNION ALL SELECT '092','monitor',id::text,to_jsonb(m),'legacyOverride' FROM intel_monitor m
UNION ALL SELECT '092','global',id,to_jsonb(g),'retire_resource_ceiling' FROM source_global_budget g
UNION ALL SELECT '092','provider',provider,to_jsonb(b),'retire_resource_ceiling' FROM source_provider_budget b;
UPDATE plan_collection_policy SET daily_requests=NULL,
  daily_resources=CASE WHEN plan_tier='free' THEN 5000 ELSE 10000 END,
  max_batch_limit=CASE WHEN plan_tier='free' THEN 5000 ELSE 10000 END,
  max_lookback_days=CASE WHEN plan_tier='free' THEN 90 ELSE 180 END, revision=revision+1,updated_at=now();
ALTER TABLE intel_monitor ALTER COLUMN daily_item_budget DROP NOT NULL, ALTER COLUMN daily_item_budget DROP DEFAULT;
ALTER TABLE intel_monitor DROP CONSTRAINT intel_monitor_daily_item_budget_check,
  ADD CONSTRAINT intel_monitor_daily_item_budget_check CHECK (daily_item_budget BETWEEN 20 AND 1000000);
ALTER TABLE source_global_budget ALTER COLUMN daily_social_item_ceiling DROP NOT NULL;
UPDATE source_global_budget SET daily_social_item_ceiling=NULL,revision=revision+1;
ALTER TABLE source_provider_budget ALTER COLUMN daily_resources DROP NOT NULL, ALTER COLUMN monthly_resources DROP NOT NULL;
UPDATE source_provider_budget SET daily_resources=NULL,monthly_resources=NULL,revision=revision+1;
CREATE OR REPLACE FUNCTION provider_ready_at(provider_name text, resources integer) RETURNS timestamptz
LANGUAGE sql STABLE AS $$
 SELECT COALESCE((
  SELECT CASE WHEN NOT b.enabled OR LEAST(b.daily_requests,b.monthly_requests)<1 THEN 'infinity'::timestamptz
   ELSE GREATEST(b.last_request_at+b.minimum_interval_ms*interval '1 millisecond',
     CASE WHEN totals.month_requests>=b.monthly_requests THEN (clock.month_start+interval '1 month') AT TIME ZONE 'UTC' END,
     CASE WHEN totals.day_requests>=b.daily_requests THEN (clock.today+interval '1 day') AT TIME ZONE 'UTC' END,now()) END
  FROM source_provider_budget b
  CROSS JOIN (SELECT (now() AT TIME ZONE 'UTC')::date today,date_trunc('month',now() AT TIME ZONE 'UTC') month_start) clock
  CROSS JOIN LATERAL (
    SELECT COALESCE(SUM(requests),0) month_requests,COALESCE(SUM(requests) FILTER(WHERE day=clock.today),0) day_requests
    FROM source_provider_usage WHERE provider=b.provider AND day>=clock.month_start::date AND day<=clock.today) totals
  WHERE b.provider=provider_name),'infinity'::timestamptz)
$$;
