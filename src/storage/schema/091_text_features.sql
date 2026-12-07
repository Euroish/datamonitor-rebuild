CREATE TABLE content_text_feature (
  content_id uuid PRIMARY KEY REFERENCES content(id) ON DELETE CASCADE,
  projection_sha256 text NOT NULL,
  method_version text NOT NULL,
  sentiment_label text NOT NULL CHECK (sentiment_label IN ('positive','negative','neutral','unclassified')),
  sentiment_score double precision NOT NULL,
  intents text[] NOT NULL,
  clauses_json jsonb NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE intel_rollup_bucket
  ADD COLUMN eligible_document_count integer NOT NULL DEFAULT 0,
  ADD COLUMN method_version text;
