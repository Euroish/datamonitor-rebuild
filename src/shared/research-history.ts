// Preview, receipts and evidence filters must normalize with the same database collation.
export function researchIdSql(user: string, keyword: string) {
  return `encode(sha256(convert_to(${user}::text || ':' ||
    lower(nullif(btrim(regexp_replace(${keyword}, '\\s+', ' ', 'g')), '')), 'UTF8')), 'hex')`;
}

export function communityResearchIdSql(user: string, community: string) {
  return `encode(sha256(convert_to('community:' || ${user}::text || ':' ||
    lower(nullif(btrim(${community}), '')), 'UTF8')), 'hex')`;
}

// Requires job j, collection_source cs and platform p. A search for "r/foo"
// is not the community feed. Never infer a missing snapshot from a later revision.
export function researchJobJoinSql(browser: string, user: string) {
  return `LEFT JOIN LATERAL (
    SELECT COALESCE(identity.query, 'r/' || identity.community) AS keyword,
      CASE WHEN identity.query IS NOT NULL THEN ${researchIdSql('j.requested_by_user_id', 'identity.query')}
        ELSE ${communityResearchIdSql('j.requested_by_user_id', 'identity.community')} END AS id
    FROM (SELECT
      CASE WHEN j.request_json ?| ARRAY['researchKeyword','researchCommunity'] THEN NULLIF(btrim(j.request_json->>'researchKeyword'), '')
        WHEN cs.target->>'type'='search' THEN NULLIF(btrim(cs.target->>'query'), '') END AS query,
      CASE WHEN p.code='reddit' THEN
        CASE WHEN j.request_json ?| ARRAY['researchKeyword','researchCommunity'] THEN NULLIF(btrim(j.request_json->>'researchCommunity'), '')
          WHEN cs.target->>'type'='community' AND NOT cs.target ? 'query'
            THEN NULLIF(btrim(cs.target->>'community'), '') END END AS community
      WHERE ${browser} AND j.requested_by_user_id=${user} AND j.requested_by_client_kind='browser'
        AND j.purpose IN ('collect','scheduled') AND j.operation='radar' AND p.code IN ('reddit','x')
        AND NOT COALESCE(j.request_json ? 'projectId', false)
        AND (j.request_json ?| ARRAY['researchKeyword','researchCommunity']
          OR j.request_json#>>'{approval,sourceRevision}'=cs.revision::text
          OR (cs.revision=1 AND NOT COALESCE(j.request_json ? 'approval',false)))
    ) identity
  ) research ON true`;
}

// A scheduled job can acquire its billing principal after the worker claimed it.
// A shared batch with a different owner is never part of the caller's history.
export function personalBatchSql(user: string) {
  return `(cb.created_by_user_id=${user} OR (cb.created_by_user_id IS NULL
    AND j.purpose='scheduled' AND j.operation='radar' AND j.requested_by_client_kind='browser'
    AND j.requested_by_user_id=${user}))`;
}
