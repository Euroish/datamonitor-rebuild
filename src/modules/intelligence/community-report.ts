import type { Pool } from 'pg';
import type { Actor } from '../../../packages/contracts/src/access';
import { contentVisibility } from '../collection/index';
import { compileContentFilter, contentSourceTables } from '../content/index';

// One statement snapshot. Use the list's discovery predicate even for the fallback clock.
export async function communityReport(pool: Pool, actor: Actor, subreddit: string, range: { from: string; to: string }) {
  const previousFrom = new Date(2 * Date.parse(range.from) - Date.parse(range.to)).toISOString();
  const timeBasis = 'published_at_or_first_seen';
  const scope = compileContentFilter(actor, {
    platform: 'reddit', community: subreddit, kinds: ['post', 'comment'], availableOnly: true,
    from: previousFrom, to: range.to, timeBasis,
  }, undefined, {}, false, contentVisibility(actor));
  const boundary = `$${scope.values.push(range.from)}::timestamptz`;
  const { rows: [report] } = await pool.query(`
    WITH sample AS MATERIALIZED (
      SELECT c.id, c.kind, c.title, c.author_handle, c.metric_comments, c.metric_score,
        c.engagement_score, c.velocity_score, NULLIF(c.platform_details->>'flair','') flair,
        NULLIF(c.platform_details->>'subredditSubscribers','')::bigint members,
        c.created_at_source IS NULL fallback, ${scope.timeExpression} ts
      FROM ${contentSourceTables} WHERE ${scope.text}
    ), current_items AS MATERIALIZED (
      SELECT *, (ts AT TIME ZONE 'UTC')::date AS day FROM sample WHERE ts >= ${boundary}
    ), posts AS MATERIALIZED (SELECT * FROM current_items WHERE kind='post'),
    daily AS (
      SELECT day, count(*) FILTER (WHERE kind='post') AS "postCount",
        count(*) FILTER (WHERE kind='comment') AS "commentCount",
        sum(metric_comments) FILTER (WHERE kind='post') AS "sumComments"
      FROM current_items GROUP BY day
    ), tags AS (
      SELECT flair, sum(n) AS count, jsonb_object_agg(day,n) AS days
      FROM (SELECT flair, day, count(*) n FROM posts WHERE flair IS NOT NULL GROUP BY flair,day) t
      GROUP BY flair
    ), heat AS (
      SELECT extract(dow FROM ts AT TIME ZONE 'UTC') dow, extract(hour FROM ts AT TIME ZONE 'UTC') AS hour,
        count(*) AS count, round(avg(engagement_score)::numeric,2) AS "avgEngagement" FROM posts GROUP BY 1,2
    ), authors AS (
      SELECT author_handle handle, count(*) AS "postCount", sum(engagement_score) engagement
      FROM posts WHERE author_handle IS NOT NULL GROUP BY author_handle ORDER BY engagement DESC, handle LIMIT 15
    ), hot AS (
      SELECT id,title,flair,metric_score AS "metricScore",metric_comments AS "metricComments",ts AS "eventAt"
      FROM posts ORDER BY engagement_score + 0.5 * velocity_score DESC, ts DESC, id LIMIT 30
    )
    SELECT jsonb_build_object('postCount',count(*),'uniqueAuthors',count(DISTINCT author_handle),
      'subscribers',max(members),'totalComments',sum(metric_comments),'reportedPosts',count(metric_comments),
      'commentCount',(SELECT count(*) FROM current_items WHERE kind='comment'),
      'replyAuthors',(SELECT count(DISTINCT author_handle) FROM current_items WHERE kind='comment'),
      'fallbackCount',(SELECT count(*) FROM current_items WHERE fallback),
      'latestAt',(SELECT max(ts) FROM current_items),
      'previousPosts',(SELECT count(*) FROM sample WHERE kind='post' AND ts < ${boundary}),
      'previousComments',(SELECT count(*) FROM sample WHERE kind='comment' AND ts < ${boundary})) summary,
      ARRAY(SELECT to_jsonb(daily) FROM daily ORDER BY day) trend,
      ARRAY(SELECT to_jsonb(tags) FROM tags ORDER BY count DESC,flair LIMIT 12) flairs,
      ARRAY(SELECT to_jsonb(heat) FROM heat ORDER BY dow,hour) AS "postingHeatmap",
      ARRAY(SELECT to_jsonb(authors) FROM authors) AS "topAuthors",
      ARRAY(SELECT to_jsonb(hot) FROM hot) AS "topPosts"
    FROM posts`, scope.values);
  return { subreddit, window: { ...range, previousFrom, timeBasis }, ...report };
}
