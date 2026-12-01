ALTER TABLE intel_monitor_source ADD COLUMN next_due_at TIMESTAMPTZ;

-- Preserve the next scheduled dispatch of monitors created before per-source cadence.
UPDATE intel_monitor_source ms
SET next_due_at = m.next_due_at
FROM intel_monitor m
WHERE m.id = ms.monitor_id;
