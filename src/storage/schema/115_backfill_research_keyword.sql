-- Legacy jobs have no target history. Only the approved revision or an
-- unchanged initial source establishes the original target. Never rewrite a snapshot.
UPDATE source_collection_job j
SET request_json = COALESCE(j.request_json, '{}'::jsonb) ||
  CASE WHEN cs.target->>'type'='search'
    THEN jsonb_build_object('researchKeyword', btrim(cs.target->>'query'))
    ELSE jsonb_build_object('researchCommunity', btrim(cs.target->>'community')) END
FROM collection_source cs JOIN source p ON p.id=cs.platform_id
WHERE cs.id=j.collection_source_id AND p.code IN ('reddit','x')
  AND j.purpose IN ('collect','scheduled') AND j.operation='radar'
  AND j.requested_by_client_kind='browser' AND j.requested_by_user_id IS NOT NULL
  AND (j.request_json IS NULL OR jsonb_typeof(j.request_json)='object')
  AND NOT COALESCE(j.request_json ?| ARRAY['projectId','researchKeyword','researchCommunity'],false)
  AND (j.request_json#>>'{approval,sourceRevision}'=cs.revision::text
    OR (cs.revision=1 AND NOT COALESCE(j.request_json ? 'approval',false)))
  AND ((cs.target->>'type'='search' AND NULLIF(btrim(cs.target->>'query'),'') IS NOT NULL)
    OR (p.code='reddit' AND cs.target->>'type'='community' AND NOT cs.target ? 'query'
      AND NULLIF(btrim(cs.target->>'community'),'') IS NOT NULL));
