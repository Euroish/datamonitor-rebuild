BEGIN;

ALTER TABLE app_auth_challenge
  ADD COLUMN challenge_id TEXT,
  ADD COLUMN code_hash TEXT,
  ADD COLUMN attempts_remaining INTEGER,
  ADD CONSTRAINT app_auth_challenge_code_check CHECK (
    (challenge_id IS NULL AND code_hash IS NULL AND attempts_remaining IS NULL)
    OR (purpose='register' AND challenge_id IS NOT NULL AND challenge_id ~ '^[A-Za-z0-9_-]{43}$'
        AND code_hash IS NOT NULL AND code_hash ~ '^[0-9a-f]{64}$'
        AND attempts_remaining IS NOT NULL AND attempts_remaining BETWEEN 0 AND 5)
  );

CREATE UNIQUE INDEX app_auth_challenge_id_idx ON app_auth_challenge(challenge_id)
  WHERE challenge_id IS NOT NULL;

COMMIT;
