\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL statement_timeout='10s';
SET LOCAL TIME ZONE 'UTC';
-- Pass the rollout instant and cutoff as psql variables. Count new identities, not updates.
SELECT :'start'::timestamptz AS window_start, LEAST(now(),:'stop'::timestamptz) AS observed_through;
SELECT provider,status,count(*) jobs,sum(request_count) dispatches,sum(pages_committed) pages,sum(records_processed) processed,sum(records_inserted) inserted
FROM source_collection_job WHERE (purpose='scheduled' OR request_json ? 'autoMonitorId') AND created_at >= :'start' AND created_at < :'stop'
GROUP BY provider,status ORDER BY provider,status;
WITH primary_ids AS (
  SELECT DISTINCT c.id,p.code,c.first_seen_at FROM source_collection_job j JOIN collection_batch b ON b.job_id=j.id AND b.visibility='shared' AND b.discarded_at IS NULL
  JOIN collection_source cs ON cs.id=b.collection_source_id AND cs.reader_policy='primary' AND cs.feed_lane<>'monitor_only'
  JOIN collection_batch_item i ON i.batch_id=b.id JOIN content c ON c.id=i.content_id AND c.kind IN ('article','post') AND c.availability='available'
  JOIN source p ON p.id=c.source_id WHERE j.purpose='scheduled' AND j.created_at>=:'start' AND j.created_at<:'stop'
    AND c.first_seen_at>=:'start' AND c.first_seen_at<:'stop'
) SELECT floor(extract(epoch FROM(first_seen_at-:'start'::timestamptz))/86400)::int+1 AS observation_day,code AS platform,count(*) new_unique_primary
FROM primary_ids GROUP BY 1,2 ORDER BY 1,2;
SELECT count(*) paid_automatic_dispatches FROM source_purchase_receipt r JOIN source_collection_job j ON j.id=r.job_id
WHERE (j.purpose='scheduled' OR j.request_json ? 'autoMonitorId') AND j.created_at>=:'start' AND j.created_at<:'stop';
COMMIT;
