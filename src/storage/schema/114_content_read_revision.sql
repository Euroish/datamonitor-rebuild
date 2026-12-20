-- Cache keys must change in the same commit as withdrawals, including batches
-- without a seeded intelligence scope. Do not serialize ingestion on one row.
CREATE TABLE IF NOT EXISTS content_read_revision (
  slot bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  writer xid8 NOT NULL,
  revision bigint NOT NULL DEFAULT 1
);

CREATE OR REPLACE FUNCTION advance_content_read_revision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tx xid8 := pg_current_xact_id();
BEGIN
  -- One increment per transaction. Reuse any unlocked slot, growing only to
  -- concurrent writer demand. The sum advances even for out-of-order commits.
  IF EXISTS (SELECT FROM content_read_revision WHERE writer = tx) THEN RETURN NULL; END IF;
  UPDATE content_read_revision SET writer = tx, revision = revision + 1
    WHERE slot = (SELECT slot FROM content_read_revision LIMIT 1 FOR UPDATE SKIP LOCKED);
  IF NOT FOUND THEN INSERT INTO content_read_revision(writer) VALUES (tx); END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE TRIGGER content_read_changed AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON content
  FOR EACH STATEMENT EXECUTE FUNCTION advance_content_read_revision();
CREATE OR REPLACE TRIGGER content_read_discovery AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON content_discovery
  FOR EACH STATEMENT EXECUTE FUNCTION advance_content_read_revision();
CREATE OR REPLACE TRIGGER content_read_membership AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON collection_batch_item
  FOR EACH STATEMENT EXECUTE FUNCTION advance_content_read_revision();
CREATE OR REPLACE TRIGGER content_read_batch AFTER INSERT OR DELETE OR TRUNCATE OR
  UPDATE OF visibility, discarded_at, created_by_user_id, collection_source_id ON collection_batch
  FOR EACH STATEMENT EXECUTE FUNCTION advance_content_read_revision();
-- State, feed_lane, target, monitor bindings, role and open-topic ACL changes
-- already advance intel_precompute_acl. Also cover source metadata filters.
CREATE OR REPLACE TRIGGER content_read_source AFTER UPDATE OF delivery_mode, source_group, tier, platform_id ON collection_source
  FOR EACH STATEMENT EXECUTE FUNCTION advance_content_read_revision();

CREATE INDEX IF NOT EXISTS idx_content_facets_published ON content(created_at_source)
  INCLUDE (id, source_id, kind, availability) WHERE created_at_source IS NOT NULL;
