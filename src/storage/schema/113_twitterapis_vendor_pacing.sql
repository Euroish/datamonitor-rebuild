-- Match TwitterAPIs vendor 1-request/5s rate window while keeping 429 retryable backoff.
BEGIN;

UPDATE source_provider_budget
SET minimum_interval_ms = 5100, revision = revision + 1
WHERE provider = 'twitterapis' AND minimum_interval_ms < 5100;

COMMIT;
