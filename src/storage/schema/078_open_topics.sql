-- Publication is explicit and starts disabled. Keep source rows when withdrawing
-- permission: they also prevent legacy anonymous readers from exposing the
-- canonical fields after a source is withdrawn or its feed lane changes.
CREATE TABLE intel_open_topic (
  slug TEXT PRIMARY KEY CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 64),
  question TEXT NOT NULL CHECK (char_length(btrim(question)) BETWEEN 1 AND 240),
  monitor_id UUID REFERENCES intel_monitor(id) ON DELETE SET NULL,
  published BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE intel_open_topic_source (
  topic_slug TEXT NOT NULL REFERENCES intel_open_topic(slug) ON DELETE RESTRICT,
  collection_source_id UUID NOT NULL REFERENCES collection_source(id) ON DELETE RESTRICT,
  authorization_basis TEXT NOT NULL CHECK (char_length(btrim(authorization_basis)) BETWEEN 1 AND 1000),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  allowed_providers TEXT[] NOT NULL DEFAULT '{}'::text[] CHECK (
    cardinality(allowed_providers) <= 16 AND array_position(allowed_providers, NULL) IS NULL
      AND array_position(allowed_providers, '') IS NULL
  ),
  allow_title BOOLEAN NOT NULL DEFAULT FALSE,
  allow_excerpt BOOLEAN NOT NULL DEFAULT FALSE,
  allow_url BOOLEAN NOT NULL DEFAULT FALSE,
  allow_community BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (topic_slug, collection_source_id)
);

CREATE INDEX idx_intel_open_topic_source_source ON intel_open_topic_source (collection_source_id);

-- A disabled grant is also a tombstone for legacy readers. Deleting it could
-- make previously restricted canonical fields public through an older route.
CREATE FUNCTION retain_open_topic_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.topic_slug IS DISTINCT FROM OLD.topic_slug
    OR NEW.collection_source_id IS DISTINCT FROM OLD.collection_source_id THEN
    RAISE EXCEPTION 'Disable an open topic source instead of deleting or moving it';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER retain_open_topic_source BEFORE DELETE OR UPDATE OF topic_slug, collection_source_id ON intel_open_topic_source
  FOR EACH ROW EXECUTE FUNCTION retain_open_topic_source();
