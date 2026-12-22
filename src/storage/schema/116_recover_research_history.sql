-- Older monitor sources can advance revision when only their schedule changes.
-- Match the immutable, timestamped batch label to the generated search label.
-- Never use a changed source alone, or overwrite an existing job snapshot.
UPDATE source_collection_job j
SET request_json = coalesce(j.request_json, '{}'::jsonb) ||
  jsonb_build_object('researchKeyword', btrim(cs.target->>'query'))
FROM collection_source cs JOIN source p ON p.id=cs.platform_id
WHERE j.collection_source_id=cs.id AND p.code IN ('x','reddit')
  AND cs.target->>'type'='search' AND nullif(btrim(cs.target->>'query'),'') IS NOT NULL
  AND j.operation='radar' AND j.purpose IN ('collect','scheduled')
  AND j.requested_by_client_kind='browser' AND j.requested_by_user_id IS NOT NULL
  AND (j.request_json IS NULL OR jsonb_typeof(j.request_json)='object')
  AND NOT coalesce(j.request_json ?| ARRAY['projectId','researchKeyword','researchCommunity'],false)
  AND (
    EXISTS (
      SELECT 1 FROM collection_batch b
      WHERE b.job_id=j.id AND b.collection_source_id=cs.id
        AND lower(substring(b.label FROM '^(.+) · [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} UTC$')) IN (
          p.code || ': ' || lower(btrim(cs.target->>'query')),
          'kw ' || p.code || ': ' || lower(btrim(cs.target->>'query')))
    )
    OR (j.purpose='scheduled' AND cs.monitor_managed AND cs.updated_at<=j.created_at
        AND NOT coalesce(j.request_json ? 'approval',false)
        AND NOT EXISTS (SELECT 1 FROM collection_batch b WHERE b.job_id=j.id))
  );
