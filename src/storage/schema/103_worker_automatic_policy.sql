ALTER TABLE source_worker_heartbeat
  ADD COLUMN automatic_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN automatic_source_ids uuid[];
