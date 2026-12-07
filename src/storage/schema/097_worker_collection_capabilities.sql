ALTER TABLE source_worker_heartbeat ADD COLUMN enabled_providers text[] NOT NULL DEFAULT '{}';
