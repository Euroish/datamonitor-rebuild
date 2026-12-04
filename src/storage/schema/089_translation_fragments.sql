ALTER TABLE content_translation DROP CONSTRAINT content_translation_variant_check;
ALTER TABLE content_translation ADD CONSTRAINT content_translation_variant_check CHECK (variant IN ('card','detail','fragment'));
CREATE INDEX idx_content_translation_fragment_expiry ON content_translation(updated_at) WHERE variant='fragment';
