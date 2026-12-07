-- Snapshots older than this revision may contain withdrawn data. Start closed.
ALTER TABLE intel_precompute_scope ADD COLUMN minimum_read_revision bigint NOT NULL DEFAULT 1;
UPDATE intel_precompute_scope SET minimum_read_revision=revision WHERE revision>1;

-- Events carry both the historical community and the discovery being removed.
-- Fold repeated memberships into one update per scope and one per dirty bucket.
CREATE FUNCTION intel_apply_scope_events(events jsonb) RETURNS void LANGUAGE sql AS $$
 WITH event AS MATERIALIZED (
   SELECT DISTINCT id,community,ts,source,hard FROM jsonb_to_recordset(events)
     AS e(id uuid,community text,ts timestamptz,source uuid,hard boolean)
 ), impacted AS MATERIALIZED (
   SELECT DISTINCT s.key,e.ts,e.hard FROM event e JOIN intel_precompute_scope s ON
     (s.kind='community' AND s.subject=lower(e.community)) OR
     (s.kind='baseline30' AND s.scope_json->'communities' ? lower(e.community)) OR
     (s.kind='monitor' AND (s.scope_json->'sourceIds' ? e.source::text OR EXISTS
       (SELECT 1 FROM content_discovery d WHERE d.content_id=e.id AND s.scope_json->'sourceIds' ? d.collection_source_id::text)))
   WHERE e.hard OR e.ts IS NULL OR e.ts>=now()-interval '180 days'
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
CREATE OR REPLACE FUNCTION intel_content_dirty_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM intel_apply_scope_events((SELECT jsonb_agg(jsonb_build_object('id',v.id,'community',v.community_name,'ts',v.created_at_source,'hard',TG_OP<>'INSERT')) FROM
   (SELECT OLD.* WHERE TG_OP<>'INSERT' UNION ALL SELECT NEW.* WHERE TG_OP<>'DELETE') v));
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION intel_discovery_dirty_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM intel_apply_scope_events((SELECT jsonb_agg(jsonb_build_object('id',c.id,'community',c.community_name,'ts',c.created_at_source,'source',v.collection_source_id,'hard',TG_OP<>'INSERT' OR cs.feed_lane='monitor_only' OR EXISTS(SELECT 1 FROM intel_open_topic_source o WHERE o.collection_source_id=cs.id))) FROM
   (SELECT OLD.* WHERE TG_OP<>'INSERT' UNION ALL SELECT NEW.* WHERE TG_OP<>'DELETE') v JOIN content c ON c.id=v.content_id JOIN collection_source cs ON cs.id=v.collection_source_id)); RETURN NULL;
END $$;
DROP FUNCTION intel_dirty_content(jsonb);
DROP TRIGGER intel_batch_acl ON collection_batch;
DROP TRIGGER intel_batch_item_acl ON collection_batch_item;
CREATE FUNCTION intel_batch_item_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM intel_apply_scope_events((SELECT jsonb_agg(jsonb_build_object('id',c.id,'community',c.community_name,'ts',c.created_at_source,'source',b.collection_source_id,'hard',TG_OP='DELETE' OR b.visibility='private' OR b.id IS NULL)) FROM changed i JOIN content c ON c.id=i.content_id LEFT JOIN collection_batch b ON b.id=i.batch_id)); RETURN NULL;
END $$;
CREATE TRIGGER intel_item_added AFTER INSERT ON collection_batch_item REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION intel_batch_item_event();
CREATE TRIGGER intel_item_removed AFTER DELETE ON collection_batch_item REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION intel_batch_item_event();
CREATE FUNCTION intel_batch_access_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM intel_apply_scope_events((SELECT jsonb_agg(jsonb_build_object('id',c.id,'community',c.community_name,'ts',c.created_at_source,'source',v.source,'hard',true)) FROM collection_batch_item i JOIN content c ON c.id=i.content_id CROSS JOIN (VALUES (OLD.collection_source_id),(NEW.collection_source_id)) v(source) WHERE i.batch_id=NEW.id)); RETURN NULL;
END $$;
CREATE TRIGGER intel_batch_access AFTER UPDATE ON collection_batch FOR EACH ROW WHEN ((OLD.visibility,OLD.discarded_at,OLD.created_by_user_id,OLD.collection_source_id) IS DISTINCT FROM (NEW.visibility,NEW.discarded_at,NEW.created_by_user_id,NEW.collection_source_id)) EXECUTE FUNCTION intel_batch_access_event();
-- A new open-topic binding can remove canonical items from anonymous visibility.
CREATE TRIGGER intel_topic_acl AFTER INSERT ON intel_open_topic_source FOR EACH STATEMENT EXECUTE FUNCTION intel_acl_changed_trigger();
