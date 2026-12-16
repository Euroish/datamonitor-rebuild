-- Correct completeness metadata only. Preserve the acquired text, URLs and evidence history.
UPDATE content SET platform_details=jsonb_set(platform_details,'{textCompleteness}','"summary"')
WHERE kind='article' AND platform_details->>'textCompleteness'='full'
  AND regexp_replace(split_part(platform_details->>'feedUrl','/',3),'^www\.','') IN (
    'quantamagazine.org','theguardian.com','theverge.com','eurogamer.net',
    'infoq.com','developer.nvidia.com','arxiv.org','youtube.com'
  );
