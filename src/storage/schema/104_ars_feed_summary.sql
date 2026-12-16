-- Production lead includes "Read full article"; content:encoded carries an excerpt.
UPDATE content SET platform_details=jsonb_set(platform_details,'{textCompleteness}','"summary"')
WHERE kind='article' AND platform_details->>'textCompleteness'='full'
  AND split_part(platform_details->>'feedUrl','/',3) ~ '(^|\.)arstechnica\.com$';
