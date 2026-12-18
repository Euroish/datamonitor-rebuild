BEGIN;
ALTER TABLE source_collection_job DROP CONSTRAINT source_collection_job_max_pages_check;
ALTER TABLE source_collection_job ADD CONSTRAINT source_collection_job_max_pages_check
  CHECK (max_pages IS NULL OR max_pages BETWEEN 1 AND
    CASE WHEN provider='twitterapis' AND purpose='collect' AND page_size BETWEEN 1 AND 20
      THEN 2500 ELSE 500 END) NOT VALID;
COMMIT;
