-- R med M4 Slice 2: Derivative translation & key-sentence summary cache.
-- Canonical content.title / content.body_text are NEVER overwritten.
-- Content-addressed by (content_hash, target_lang, variant, prompt_version) for cross-user reuse,
-- with content_id CASCADE and visibility-gated reads so deletions/revocations invalidate derivatives.

CREATE TABLE IF NOT EXISTS content_translation (
  content_hash TEXT NOT NULL,
  target_lang TEXT NOT NULL,
  variant TEXT NOT NULL CHECK (variant IN ('card', 'detail')),
  prompt_version TEXT NOT NULL,
  content_id UUID REFERENCES content(id) ON DELETE CASCADE,
  source_lang TEXT,
  status TEXT NOT NULL CHECK (status IN ('ready', 'not_needed', 'failed')),
  provider TEXT NOT NULL,
  title_translated TEXT,
  summary_translated TEXT,
  key_points_translated JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_key_points JSONB NOT NULL DEFAULT '[]'::jsonb,
  error_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (content_hash, target_lang, variant, prompt_version)
);

CREATE INDEX IF NOT EXISTS idx_content_translation_content_lookup
  ON content_translation (content_id, target_lang, variant, prompt_version)
  WHERE content_id IS NOT NULL;
