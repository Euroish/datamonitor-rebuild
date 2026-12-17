-- An event targets all audiences. The audience-first unique index cannot seek by community.
CREATE INDEX idx_intel_scope_kind_subject ON intel_precompute_scope(kind, subject);

CREATE OR REPLACE FUNCTION intel_apply_scope_events(events jsonb) RETURNS void LANGUAGE sql AS $$
 WITH event AS MATERIALIZED (
   SELECT DISTINCT id,lower(community) AS community,ts,source,hard FROM jsonb_to_recordset(events)
     AS e(id uuid,community text,ts timestamptz,source uuid,hard boolean)
   WHERE e.hard OR e.ts IS NULL OR e.ts>=now()-interval '180 days'
 ), impacted AS MATERIALIZED (
   -- Keep the monitor membership subquery out of the community join plan.
   SELECT s.key,e.ts,e.hard FROM event e JOIN intel_precompute_scope s
     ON s.kind='community' AND s.subject=e.community
   UNION ALL
   SELECT s.key,e.ts,e.hard FROM event e JOIN intel_precompute_scope s
     ON s.kind='baseline30' AND s.scope_json->'communities' ? e.community
   UNION ALL
   SELECT s.key,e.ts,e.hard FROM event e JOIN intel_precompute_scope s
     ON s.kind='monitor' AND (s.scope_json->'sourceIds' ? e.source::text OR EXISTS
       (SELECT 1 FROM content_discovery d WHERE d.content_id=e.id AND s.scope_json->'sourceIds' ? d.collection_source_id::text))
 ), bumped AS (
   UPDATE intel_precompute_scope s SET revision=s.revision+1,
     minimum_read_revision=CASE WHEN x.hard THEN s.revision+1 ELSE s.minimum_read_revision END,
     seeded=s.seeded AND NOT x.unknown_time FROM
     (SELECT key,bool_or(hard) hard,bool_or(ts IS NULL) unknown_time FROM impacted GROUP BY key) x WHERE s.key=x.key
 ) INSERT INTO intel_rollup_dirty(scope_key,bucket_size,bucket_at)
 SELECT key,'1d',date_trunc('day',ts,'UTC') FROM impacted WHERE ts>=now()-interval '180 days'
 UNION SELECT key,'6h',date_bin('6 hours',ts,'2000-01-01'::timestamptz) FROM impacted WHERE ts>=now()-interval '14 days'
 ON CONFLICT(scope_key,bucket_size,bucket_at) DO UPDATE SET revision=intel_rollup_dirty.revision+1;
$$;

-- Fold all writes in one statement before touching the same revision and bucket rows.
-- Preserve the BEFORE DELETE content trigger: discovery edges still exist at that point.
CREATE FUNCTION intel_content_page_dirty() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE events jsonb;
BEGIN
  SELECT jsonb_agg(jsonb_build_object('id',id,'community',community_name,'ts',created_at_source,'hard',TG_OP='UPDATE'))
    INTO events FROM new_rows;
  IF events IS NULL THEN RETURN NULL; END IF;
  IF TG_OP='UPDATE' THEN
    SELECT events || jsonb_agg(jsonb_build_object('id',id,'community',community_name,'ts',created_at_source,'hard',true))
      INTO events FROM old_rows;
  END IF;
  PERFORM intel_apply_scope_events(events);
  RETURN NULL;
END $$;

CREATE FUNCTION intel_discovery_page_dirty() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE events jsonb;
BEGIN
  SELECT jsonb_agg(jsonb_build_object('id',c.id,'community',c.community_name,'ts',c.created_at_source,
      'source',n.collection_source_id,'hard',TG_OP='UPDATE' OR cs.feed_lane='monitor_only' OR EXISTS
      (SELECT 1 FROM intel_open_topic_source o WHERE o.collection_source_id=cs.id)))
    INTO events FROM new_rows n JOIN content c ON c.id=n.content_id JOIN collection_source cs ON cs.id=n.collection_source_id;
  IF events IS NULL THEN RETURN NULL; END IF;
  IF TG_OP='UPDATE' THEN
    SELECT events || jsonb_agg(jsonb_build_object('id',c.id,'community',c.community_name,'ts',c.created_at_source,
        'source',o.collection_source_id,'hard',true))
      INTO events FROM old_rows o JOIN content c ON c.id=o.content_id;
  END IF;
  PERFORM intel_apply_scope_events(events);
  RETURN NULL;
END $$;

DROP TRIGGER intel_content_dirty ON content;
CREATE TRIGGER intel_content_added AFTER INSERT ON content REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION intel_content_page_dirty();
CREATE TRIGGER intel_content_changed AFTER UPDATE ON content REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION intel_content_page_dirty();

DROP TRIGGER intel_discovery_dirty ON content_discovery;
CREATE TRIGGER intel_discovery_added AFTER INSERT ON content_discovery REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION intel_discovery_page_dirty();
CREATE TRIGGER intel_discovery_changed AFTER UPDATE ON content_discovery REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION intel_discovery_page_dirty();
CREATE TRIGGER intel_discovery_removed AFTER DELETE ON content_discovery
  FOR EACH ROW EXECUTE FUNCTION intel_discovery_dirty_trigger();
