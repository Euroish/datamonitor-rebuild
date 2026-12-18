-- All-coverage analysis freezes a complete manifest and has no sample row limit.
-- Legacy task sample limits retain their existing default and range check.
ALTER TABLE intel_research_task ALTER COLUMN sample_limit DROP NOT NULL;
