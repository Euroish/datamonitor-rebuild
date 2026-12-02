-- Concrete, short-lived evidence indexes for the existing discovery and matrix results.
CREATE TABLE intel_research_analysis_result (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  project_id uuid REFERENCES monitor_project(id) ON DELETE CASCADE,
  monitor_id uuid REFERENCES intel_monitor(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('discovery', 'mention_matrix')),
  slot smallint CHECK (slot BETWEEN 0 AND 31),
  fingerprint text NOT NULL,
  request_hash text NOT NULL,
  scope_json jsonb NOT NULL,
  dependencies_json jsonb,
  response_json jsonb,
  stored_bytes integer NOT NULL CHECK (stored_bytes >= 0),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((project_id IS NULL) <> (monitor_id IS NULL)),
  CONSTRAINT intel_research_analysis_owner_slot UNIQUE (owner_user_id, slot)
);

CREATE TABLE intel_research_analysis_evidence (
  result_id uuid NOT NULL REFERENCES intel_research_analysis_result(id) ON DELETE CASCADE,
  bucket smallint NOT NULL CHECK (bucket >= 0),
  index_bytes bytea NOT NULL,
  PRIMARY KEY (result_id, bucket)
);

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_intel_research_analysis_expires ON intel_research_analysis_result (expires_at, id);

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_intel_research_analysis_owner ON intel_research_analysis_result (owner_user_id, expires_at);
