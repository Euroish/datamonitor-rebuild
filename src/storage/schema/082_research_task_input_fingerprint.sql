-- Legacy task summaries do not prove which authorized inputs they depended on.
-- NULL therefore means the result must be recomputed before it can be read.
ALTER TABLE intel_research_task ADD COLUMN input_fingerprint TEXT;
