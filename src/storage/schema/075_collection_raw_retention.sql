-- M2: Controlled raw retention for purchased upstream chunks/pages (Apify chunks & X pages).
-- Stores sanitized JSON payloads (gzip-compressed, SHA-256 verified) with explicit retention
-- and purge controls; never stores auth headers, credentials, or unrelated account data.

CREATE TABLE source_collection_raw_chunk (
  id UUID PRIMARY KEY,
  job_id UUID NOT NULL REFERENCES source_collection_job(id) ON DELETE CASCADE,
  collection_source_id UUID NOT NULL REFERENCES collection_source(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  capture_kind TEXT NOT NULL CHECK (capture_kind IN ('apify_chunk', 'x_page')),
  request_key TEXT NOT NULL,
  run_id TEXT,
  actor_build TEXT,
  execution_spec_hash TEXT,
  row_offset INTEGER NOT NULL DEFAULT 0 CHECK (row_offset >= 0),
  row_count INTEGER NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  uncompressed_bytes INTEGER NOT NULL CHECK (uncompressed_bytes >= 0),
  compressed_bytes INTEGER NOT NULL CHECK (compressed_bytes >= 0),
  payload_sha256 TEXT NOT NULL,
  normalizer_version TEXT NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL,
  retention_until TIMESTAMPTZ NOT NULL,
  purged_at TIMESTAMPTZ,
  payload_gzip BYTEA,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (job_id, request_key)
);

CREATE INDEX idx_source_raw_chunk_source_fetched
  ON source_collection_raw_chunk (collection_source_id, fetched_at DESC);

CREATE INDEX idx_source_raw_chunk_retention
  ON source_collection_raw_chunk (retention_until)
  WHERE purged_at IS NULL;
