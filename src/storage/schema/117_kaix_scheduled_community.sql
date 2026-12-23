BEGIN;

ALTER TABLE source_collection_job DROP CONSTRAINT source_collection_job_page_size_check;
ALTER TABLE source_collection_job ADD CONSTRAINT source_collection_job_page_size_check
  CHECK (page_size IS NULL OR page_size BETWEEN 1 AND CASE
    WHEN provider = 'kaix' AND purpose = 'collect' THEN 50000
    WHEN provider = 'kaix' AND purpose = 'scheduled' AND operation = 'radar' THEN 20000
    ELSE 10000 END) NOT VALID;

COMMIT;
