CREATE TABLE intel_precompute_acl (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  revision bigint NOT NULL DEFAULT 1
);
INSERT INTO intel_precompute_acl(singleton) VALUES(true);
CREATE TABLE intel_precompute_scope (
  key text PRIMARY KEY,
  audience_id uuid,
  kind text NOT NULL CHECK(kind IN ('community','baseline30','monitor')),
  subject text NOT NULL,
  scope_json jsonb NOT NULL,
  priority integer NOT NULL,
  deep boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 1,
  acl_revision bigint NOT NULL DEFAULT 0,
  seeded boolean NOT NULL DEFAULT false,
  bucket_cursor timestamptz,
  light_refreshed_at timestamptz,
  analysis_refreshed_at timestamptz,
  retry_at timestamptz,
  error_code text,
  UNIQUE NULLS NOT DISTINCT(audience_id,kind,subject)
);
CREATE TABLE intel_rollup_dirty (
  scope_key text NOT NULL REFERENCES intel_precompute_scope(key) ON DELETE CASCADE,
  bucket_at timestamptz NOT NULL,
  bucket_size text NOT NULL CHECK(bucket_size IN ('1d','6h')),
  revision bigint NOT NULL DEFAULT 1,
  PRIMARY KEY(scope_key,bucket_size,bucket_at)
);
CREATE TABLE intel_insight_snapshot (
  scope_key text NOT NULL REFERENCES intel_precompute_scope(key) ON DELETE CASCADE,
  window_days integer NOT NULL CHECK(window_days IN (7,30,90)),
  revision bigint NOT NULL,
  acl_revision bigint NOT NULL,
  generated_at timestamptz NOT NULL,
  response_json jsonb NOT NULL,
  PRIMARY KEY(scope_key,window_days)
);
ALTER TABLE intel_rollup_bucket ADD COLUMN summary_json jsonb,
  ADD COLUMN time_basis text NOT NULL DEFAULT 'published_at_or_first_seen';
ALTER TABLE intel_research_analysis_result ADD COLUMN precomputed_key text;
ALTER TABLE intel_research_analysis_result ALTER COLUMN owner_user_id DROP NOT NULL;
ALTER TABLE intel_research_analysis_result DROP CONSTRAINT research_result_subject,
  ADD CONSTRAINT research_result_subject CHECK (
    (precomputed_key IS NOT NULL AND task_id IS NULL AND slot IS NULL AND project_id IS NULL AND monitor_id IS NULL)
    OR (precomputed_key IS NULL AND ((task_id IS NOT NULL AND slot IS NULL AND project_id IS NULL AND monitor_id IS NULL)
    OR (task_id IS NULL AND ((project_id IS NULL) <> (monitor_id IS NULL))))));
CREATE INDEX idx_research_precomputed ON intel_research_analysis_result(precomputed_key) WHERE precomputed_key IS NOT NULL;

-- Concrete dirty keys stay in the content transaction, including old and new buckets.
CREATE FUNCTION intel_dirty_content(value jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE at_time timestamptz; community text; keys text[];
BEGIN
  at_time=COALESCE((value->>'created_at_source')::timestamptz,(value->>'first_seen_at')::timestamptz);
  IF at_time IS NULL OR at_time<now()-interval '180 days' THEN RETURN; END IF;
  community=lower(value->>'community_name');
  SELECT array_agg(s.key ORDER BY s.key) INTO keys FROM intel_precompute_scope s WHERE
    (s.kind='community' AND s.subject=community)
    OR (s.kind='baseline30' AND s.scope_json->'communities' ? community)
    OR (s.kind='monitor' AND EXISTS(SELECT 1 FROM content_discovery d
      WHERE d.content_id=(value->>'id')::uuid AND s.scope_json->'sourceIds' ? d.collection_source_id::text));
  IF keys IS NULL THEN RETURN; END IF;
  UPDATE intel_precompute_scope SET revision=revision+1 WHERE key=ANY(keys);
  INSERT INTO intel_rollup_dirty(scope_key,bucket_size,bucket_at)
    SELECT key,'1d',date_trunc('day',at_time,'UTC') FROM unnest(keys) key
    ON CONFLICT(scope_key,bucket_size,bucket_at) DO UPDATE SET revision=intel_rollup_dirty.revision+1;
  IF at_time>=now()-interval '14 days' THEN
    INSERT INTO intel_rollup_dirty(scope_key,bucket_size,bucket_at)
      SELECT key,'6h',date_bin('6 hours',at_time,'2000-01-01'::timestamptz) FROM unnest(keys) key
      ON CONFLICT(scope_key,bucket_size,bucket_at) DO UPDATE SET revision=intel_rollup_dirty.revision+1;
  END IF;
END $$;
CREATE FUNCTION intel_content_dirty_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN PERFORM intel_dirty_content(to_jsonb(OLD)); END IF;
  IF TG_OP<>'DELETE' THEN PERFORM intel_dirty_content(to_jsonb(NEW)); END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER intel_content_dirty AFTER INSERT OR UPDATE ON content FOR EACH ROW EXECUTE FUNCTION intel_content_dirty_trigger();
CREATE TRIGGER intel_content_delete_dirty BEFORE DELETE ON content FOR EACH ROW EXECUTE FUNCTION intel_content_dirty_trigger();
CREATE FUNCTION intel_discovery_dirty_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE value jsonb;
BEGIN
  SELECT to_jsonb(c) INTO value FROM content c WHERE c.id=COALESCE(NEW.content_id,OLD.content_id);
  PERFORM intel_dirty_content(value); RETURN NULL;
END $$;
CREATE TRIGGER intel_discovery_dirty AFTER INSERT OR UPDATE OR DELETE ON content_discovery FOR EACH ROW EXECUTE FUNCTION intel_discovery_dirty_trigger();
CREATE FUNCTION intel_acl_changed_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE intel_precompute_acl SET revision=revision+1;
  RETURN NULL;
END $$;
CREATE TRIGGER intel_batch_acl AFTER INSERT OR UPDATE OR DELETE ON collection_batch FOR EACH STATEMENT EXECUTE FUNCTION intel_acl_changed_trigger();
CREATE TRIGGER intel_batch_item_acl AFTER INSERT OR DELETE ON collection_batch_item FOR EACH STATEMENT EXECUTE FUNCTION intel_acl_changed_trigger();
CREATE TRIGGER intel_user_acl AFTER UPDATE OF role,status ON app_user FOR EACH STATEMENT EXECUTE FUNCTION intel_acl_changed_trigger();
CREATE TRIGGER intel_source_acl AFTER UPDATE OF state,feed_lane,target ON collection_source FOR EACH STATEMENT EXECUTE FUNCTION intel_acl_changed_trigger();
CREATE TRIGGER intel_monitor_acl AFTER UPDATE OF owner_user_id,config,enabled,revision OR DELETE ON intel_monitor FOR EACH STATEMENT EXECUTE FUNCTION intel_acl_changed_trigger();
CREATE TRIGGER intel_monitor_source_acl AFTER INSERT OR UPDATE OR DELETE ON intel_monitor_source FOR EACH STATEMENT EXECUTE FUNCTION intel_acl_changed_trigger();
