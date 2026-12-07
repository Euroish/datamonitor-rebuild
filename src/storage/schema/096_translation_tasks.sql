CREATE TABLE content_translation_work (
  key text PRIMARY KEY,
  version text NOT NULL,
  text text NOT NULL,
  source_lang text NOT NULL,
  target_lang text NOT NULL DEFAULT 'zh-CN',
  status text NOT NULL CHECK(status IN ('queued','running','ready','failed','unknown')),
  provider text NOT NULL,
  translated_text text,
  error_code text,
  characters integer NOT NULL CHECK(characters>=0),
  attempts integer NOT NULL DEFAULT 0,
  lease_token uuid,
  lease_until timestamptz,
  started_at timestamptz,
  translated_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX content_translation_work_queue_idx ON content_translation_work(created_at,key) WHERE status='queued';
CREATE INDEX content_translation_work_lease_idx ON content_translation_work(lease_until) WHERE status='running';
CREATE TABLE content_translation_task (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  version text NOT NULL,
  provider text NOT NULL,
  actor_json jsonb NOT NULL,
  reference_json jsonb NOT NULL,
  fragments_json jsonb NOT NULL,
  work_keys text[] NOT NULL,
  background boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','partial','ready','failed')),
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '30 days'
);
CREATE INDEX content_translation_task_owner_idx ON content_translation_task(user_id,created_at DESC);
CREATE INDEX content_translation_task_work_idx ON content_translation_task USING gin(work_keys);
CREATE INDEX content_translation_task_pending_idx ON content_translation_task(created_at) WHERE status IN ('pending','partial');
CREATE TABLE content_translation_usage (
  day date PRIMARY KEY,
  reserved_characters bigint NOT NULL DEFAULT 0,
  succeeded_characters bigint NOT NULL DEFAULT 0,
  calls integer NOT NULL DEFAULT 0,
  failed_calls integer NOT NULL DEFAULT 0,
  unknown_calls integer NOT NULL DEFAULT 0
);
