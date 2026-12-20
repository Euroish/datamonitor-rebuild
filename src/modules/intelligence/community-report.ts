import { createHash } from 'node:crypto';
import type { Static } from '@sinclair/typebox';
import type { CommunityDeepDiveQuery } from '../../../packages/contracts/src/intelligence';
import type { CommunityPage, Point } from '../../../packages/contracts/src/community';
import { fail } from '../../shared/errors';
import type { Pool } from 'pg';
import type { Actor } from '../../../packages/contracts/src/access';
import { contentVisibility } from '../collection/index';
import { compileContentFilter, contentSourceTables } from '../content/index';

import { communityCollectionStates } from './precomputed';
import { loadMonitor } from './sql';
import { tokenizeClauses } from "../../shared/text/analysis";

type TopicPost = { id: string; title: string };

function recurringTopics(posts: TopicPost[], subreddit: string) {
  const mentions = new Map<string, TopicPost[]>();
  for (const post of posts) {
    const terms = new Set<string>();
    for (const clause of tokenizeClauses(post.title, { maxTokensPerDoc: 32 })) {
      for (const [i, term] of clause.entries()) {
        if (term === subreddit || /^\d+$/.test(term)) continue;
        terms.add(term);
        if (i > 0 && clause[i - 1] !== subreddit) terms.add(clause[i - 1] + " " + term);
      }
    }
    for (const term of terms) {
      const hits = mentions.get(term) ?? [];
      hits.push(post);
      mentions.set(term, hits);
    }
  }
  const ranked = [...mentions].filter(([, hits]) => hits.length >= 2)
    .sort(([a, x], [b, y]) => y.length - x.length || b.length - a.length || a.localeCompare(b));
  const topics: { term: string; count: number; examples: TopicPost[] }[] = [];
  const seen = new Set<string>();
  for (const [term, hits] of ranked) {
    const key = hits.map(p => p.id).join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    topics.push({ term, count: hits.length, examples: hits.slice(0, 3) });
    if (topics.length === 5) break;
  }
  return { sampled: posts.length, topics };
}

// One statement snapshot. Use the list's discovery predicate even for the fallback clock.
export async function communityReport(pool: Pool, actor: Actor, subreddit: string, range: { from: string; to: string }, query: Static<typeof CommunityDeepDiveQuery> = {}) {
  const previousFrom = new Date(2 * Date.parse(range.from) - Date.parse(range.to)).toISOString();
  const timeBasis = query.timeBasis ?? 'published_at_or_first_seen';
  const excludeThreadRoots = query.excludeRootIds
    ? query.excludeRootIds.split(',').map((s) => s.trim()).filter(Boolean)
    : undefined;
  const visibility = contentVisibility(actor);
  const scope = compileContentFilter(actor, {
    platform: 'reddit', community: subreddit, kinds: ['post', 'comment'], availableOnly: true,
    timeBasis, excludeThreadRoots,
  }, undefined, {}, false, visibility);
  const boundary = `$${scope.values.push(range.from)}::timestamptz`;
  const bind = (v: unknown) => '$' + scope.values.push(v);
  const end = bind(range.to);
  const base = `
    WITH sample AS MATERIALIZED (
      SELECT c.id, c.kind, c.external_id, c.title, c.author_handle, c.metric_comments, c.metric_score, c.metrics_updated_at,
        md5(c.body_text) body_hash, c.created_at_source, ${scope.firstSeenExpression} seen,
        CASE WHEN c.kind='comment' AND c.metric_score>0 THEN length(btrim(left(c.body_text,240))) >= 20 END AS substantive,
        CASE WHEN c.kind='comment' THEN
          jsonb_path_query_first(c.content_references, '$[*] ? (@.relation == "thread_root" && @.kind == "post").externalId') #>> '{}'
        END AS root,
        c.engagement_score, c.velocity_score, NULLIF(c.platform_details->>'flair','') flair,
        NULLIF(c.platform_details->>'subredditSubscribers','')::bigint members,
        c.created_at_source IS NULL fallback, ${scope.timeExpression} ts
      FROM ${contentSourceTables} WHERE ${scope.text}
        AND ${scope.timeExpression} >= ${bind(previousFrom)}::timestamptz AND ${scope.timeExpression} < ${end}::timestamptz
    ), current_items AS MATERIALIZED (
      SELECT *, (ts AT TIME ZONE 'UTC')::date AS day,
        (created_at_source AT TIME ZONE 'UTC')::date < (seen AT TIME ZONE 'UTC')::date AS late
      FROM sample WHERE ts >= ${boundary}
    ), roots AS MATERIALIZED (
      SELECT c.id,c.external_id,c.title,${scope.timeExpression} AS root_ts FROM ${contentSourceTables}
      WHERE ${scope.text} AND c.kind='post' AND c.external_id IN (SELECT root FROM current_items WHERE root IS NOT NULL)
    ), revision AS (
      SELECT md5(jsonb_build_array(${bind(subreddit)}::text,${boundary},${end}::timestamptz,${bind(timeBasis)}::text,${bind(excludeThreadRoots?.join(',') ?? '')}::text,
        (SELECT string_agg(md5(s::text),'' ORDER BY id) FROM sample s),
        (SELECT string_agg(md5(r::text),'' ORDER BY id) FROM roots r))::text) version
    )`;
  if (query.evidenceKind) {
    const offset = query.offset ?? 0;
    const search = query.evidenceQuery?.trim() || null;
    const sort = query.evidenceSort ?? 'recent';
    const term = search ? bind(search) : null;
    const order = sort==='score' ? 's.metric_score DESC NULLS LAST,' : sort==='comments' ? 's.metric_comments DESC NULLS LAST,' : '';
    const { rows: [page] } = await pool.query<CommunityPage>(`${base}, evidence AS MATERIALIZED (
      SELECT s.* FROM current_items s JOIN content c ON c.id=s.id
      WHERE s.kind=${bind(query.evidenceKind)}
        ${query.day ? `AND s.day=${bind(query.day)}::date` : ''}
        ${query.thread ? `AND s.root=(SELECT external_id FROM roots WHERE id=${bind(query.thread)})` : ''}
        ${query.flair ? `AND s.flair=${bind(query.flair)}` : ''}
        ${query.utcDays ? `AND s.day::text=ANY(${bind(query.utcDays.split(','))}::text[])` : ''}
        ${term ? `AND (strpos(lower(s.title),lower(${term}::text))>0 OR strpos(lower(c.body_text),lower(${term}::text))>0)` : ''}
    ) SELECT version,(SELECT count(*)::int FROM evidence) total,
      ARRAY(SELECT jsonb_build_object('id',s.id,'title',s.title,'text',left(c.body_text,500),
        'handle',s.author_handle,'publishedAt',s.created_at_source,'metricScore',s.metric_score,
        'metricComments',s.metric_comments,'metricsUpdatedAt',s.metrics_updated_at)
        FROM evidence s JOIN content c ON c.id=s.id
        ORDER BY ${order}s.ts DESC,s.id LIMIT 51 OFFSET ${bind(offset)}) items FROM revision`, scope.values);
    // Legacy recent pages keep the report version. A searched/ranked page carries
    // its own scope fingerprint; only its first page accepts the report version.
    const version = search || sort!=='recent' ? createHash('md5').update(JSON.stringify([
      page.version,query.evidenceKind,search?.toLowerCase() ?? null,sort,query.day,query.thread,query.flair,query.utcDays,
    ])).digest('hex') : page.version;
    if (query.version!==version && !(offset===0 && query.version===page.version))
      fail(409,'Community data or evidence scope changed; refresh the report');
    return { ...page, version, nextOffset: page.items.length > 50 ? offset + 50 : null, items: page.items.slice(0,50) };
  }
  const { rows: [report] } = await pool.query(`${base},
    counts AS (
      SELECT s.day,r.id,count(*) replies,
        (array_agg(s.id ORDER BY s.metric_score DESC NULLS LAST,s.ts DESC,s.id))[1] reply
      FROM current_items s LEFT JOIN roots r ON r.external_id=s.root
      WHERE s.kind='comment' GROUP BY GROUPING SETS ((s.day,r.id),(r.id))
    ), ranked AS (
      SELECT *,row_number() OVER (PARTITION BY day ORDER BY (id IS NULL),replies DESC,id) pos FROM counts
    ), activity AS (
      SELECT a.day,jsonb_build_object('threadCount',count(a.id),
        'ungrouped',coalesce(sum(replies) FILTER (WHERE a.id IS NULL),0),
        'otherReplies',coalesce(sum(replies) FILTER (WHERE a.id IS NOT NULL AND pos>3),0),
        'top',coalesce(jsonb_agg(jsonb_build_object('postId',a.id,'title',r.title,'replies',replies,
          'replyId',reply,'excerpt',left(c.body_text,240)) ORDER BY pos)
          FILTER (WHERE a.id IS NOT NULL AND pos<=3),'[]')) result
      FROM ranked a LEFT JOIN roots r ON r.id=a.id LEFT JOIN content c ON c.id=a.reply AND pos<=3 GROUP BY a.day
    ), posts AS MATERIALIZED (
      SELECT *,
        CASE WHEN metric_score IS NOT NULL THEN row_number() OVER (PARTITION BY day ORDER BY metric_score DESC, id) END AS day_rn,
        CASE WHEN metric_score IS NOT NULL THEN row_number() OVER (ORDER BY metric_score DESC, id) END AS win_rn
      FROM current_items WHERE kind='post'
    ), threads AS MATERIALIZED (
      SELECT p.id, count(*) AS replies
      FROM posts p JOIN current_items r ON r.root=p.external_id
      GROUP BY p.id
    ), highlights AS (
      SELECT DISTINCT ON (r.root) r.id, r.root, r.metric_score AS score, r.ts, p.id AS "postId", p.title
      FROM current_items r JOIN posts p ON p.external_id=r.root
      WHERE r.substantive AND lower(coalesce(r.author_handle,'')) <> 'automoderator'
      ORDER BY r.root, r.metric_score DESC, r.ts DESC, r.id
    ), reply_age AS (
      SELECT s.day,
        count(*) FILTER (WHERE r.id IS NOT NULL AND (r.root_ts AT TIME ZONE 'UTC')::date >= s.day)::int AS new_day,
        count(*) FILTER (WHERE r.id IS NOT NULL AND (r.root_ts AT TIME ZONE 'UTC')::date < s.day)::int AS old_day
      FROM current_items s LEFT JOIN roots r ON r.external_id=s.root
      WHERE s.kind='comment' GROUP BY s.day
    ), obs_pairs AS (
      SELECT p.day, count(*)::int AS pairs, sum(o.last_score - o.first_score)::float8 AS delta
      FROM posts p
      JOIN LATERAL (
        SELECT count(*) FILTER (WHERE coalesce((co.metrics->>'reddit.score')::float8, (co.metrics->>'score')::float8) IS NOT NULL) AS n,
          (array_agg(coalesce((co.metrics->>'reddit.score')::float8, (co.metrics->>'score')::float8)
            ORDER BY coalesce(co.source_observed_at, co.fetched_at) ASC, co.id ASC)
            FILTER (WHERE coalesce((co.metrics->>'reddit.score')::float8, (co.metrics->>'score')::float8) IS NOT NULL))[1] AS first_score,
          (array_agg(coalesce((co.metrics->>'reddit.score')::float8, (co.metrics->>'score')::float8)
            ORDER BY coalesce(co.source_observed_at, co.fetched_at) DESC, co.id DESC)
            FILTER (WHERE coalesce((co.metrics->>'reddit.score')::float8, (co.metrics->>'score')::float8) IS NOT NULL))[1] AS last_score
        FROM content_observation co WHERE co.content_id = p.id
      ) o ON o.n >= 2
      GROUP BY p.day
    ), author_roles AS (
      SELECT
        count(*) FILTER (WHERE has_post AND NOT has_comment)::int AS posters_only,
        count(*) FILTER (WHERE has_comment AND NOT has_post)::int AS commenters_only,
        count(*) FILTER (WHERE has_post AND has_comment)::int AS both_roles
      FROM (
        SELECT author_handle, bool_or(kind='post') AS has_post, bool_or(kind='comment') AS has_comment
        FROM current_items WHERE author_handle IS NOT NULL GROUP BY author_handle
      ) ar
    ), daily_outliers AS (
      SELECT day,
        CASE WHEN count(metric_score) > 0 THEN coalesce(sum(metric_score) FILTER (WHERE day_rn > 1), 0)::float8 END AS excl_top1,
        CASE WHEN count(metric_score) > 0 THEN coalesce(sum(metric_score) FILTER (WHERE day_rn > 3), 0)::float8 END AS excl_top3,
        coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'score', metric_score) ORDER BY day_rn) FILTER (WHERE day_rn <= 3), '[]'::jsonb) AS top3_posts
      FROM posts GROUP BY day
    ), daily AS (
      SELECT day,
        count(*) FILTER (WHERE kind='post' AND late) AS post_late,
        count(*) FILTER (WHERE kind='comment' AND late) AS comment_late,
        max(created_at_source) FILTER (WHERE kind='post') AS post_published,
        max(created_at_source) FILTER (WHERE kind='comment') AS comment_published,
        max(seen) FILTER (WHERE kind='post') AS post_seen,
        max(seen) FILTER (WHERE kind='comment') AS comment_seen,
        count(*) FILTER (WHERE kind='post') AS "postCount",
        count(*) FILTER (WHERE kind='comment') AS "commentCount",
        count(DISTINCT author_handle) FILTER (WHERE author_handle IS NOT NULL)::int AS "uniqueAuthors",
        sum(metric_comments) FILTER (WHERE kind='post') AS "sumComments",
        count(metric_comments) FILTER (WHERE kind='post') AS "reportedPosts",
        sum(metric_score) FILTER (WHERE kind='post') AS "sumScore",
        count(metric_score) FILTER (WHERE kind='post') AS "scoredPosts",
        percentile_cont(0.5) WITHIN GROUP (ORDER BY metric_score) FILTER (WHERE kind='post' AND metric_score IS NOT NULL)::float8 AS "medianScore",
        percentile_cont(0.9) WITHIN GROUP (ORDER BY metric_score) FILTER (WHERE kind='post' AND metric_score IS NOT NULL)::float8 AS "p90Score",
        (array_agg(jsonb_build_object('id',id,'title',title,'score',metric_score)
          ORDER BY metric_score DESC NULLS LAST,id) FILTER (WHERE kind='post' AND metric_score IS NOT NULL))[1] AS "topScore"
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
      SELECT id,title,flair,metric_score AS "metricScore",metric_comments AS "metricComments",ts AS "eventAt",metrics_updated_at AS "metricsUpdatedAt"
      FROM posts ORDER BY metric_score DESC NULLS LAST, metric_comments DESC NULLS LAST, ts DESC, id LIMIT 30
    )
    SELECT (jsonb_build_object('postCount',count(*),'totalCount',(SELECT count(*) FROM current_items),'uniqueAuthors',count(DISTINCT author_handle),
      'subscribers',max(members),'totalComments',sum(metric_comments),'reportedPosts',count(metric_comments),
      'commentCount',(SELECT count(*) FROM current_items WHERE kind='comment'),
      'postsWithReplies',(SELECT count(*) FROM threads),
      'replyAuthors',(SELECT count(DISTINCT author_handle) FROM current_items WHERE kind='comment'),
      'fallbackCount',(SELECT count(*) FROM current_items WHERE fallback),
      'latestAt',(SELECT max(ts) FROM current_items),
      'previousPosts',(SELECT count(*) FROM sample WHERE kind='post' AND ts < ${boundary}),
      'previousComments',(SELECT count(*) FROM sample WHERE kind='comment' AND ts < ${boundary}))
      || jsonb_build_object(
      'postersOnly',(SELECT coalesce(posters_only,0) FROM author_roles),
      'commentersOnly',(SELECT coalesce(commenters_only,0) FROM author_roles),
      'bothPostAndComment',(SELECT coalesce(both_roles,0) FROM author_roles),
      'unknownAuthorPosts',(SELECT count(*)::int FROM current_items WHERE kind='post' AND author_handle IS NULL),
      'unknownAuthorComments',(SELECT count(*)::int FROM current_items WHERE kind='comment' AND author_handle IS NULL),
      'returningAuthors',(SELECT count(DISTINCT c.author_handle)::int FROM current_items c WHERE c.author_handle IS NOT NULL AND EXISTS (SELECT 1 FROM sample prev WHERE prev.ts < ${boundary} AND prev.author_handle = c.author_handle)),
      'medianScore',percentile_cont(0.5) WITHIN GROUP (ORDER BY metric_score) FILTER (WHERE metric_score IS NOT NULL)::float8,
      'p90Score',percentile_cont(0.9) WITHIN GROUP (ORDER BY metric_score) FILTER (WHERE metric_score IS NOT NULL)::float8,
      'excludedTop1Score',CASE WHEN count(metric_score) > 0 THEN coalesce(sum(metric_score) FILTER (WHERE win_rn > 1), 0)::float8 END,
      'excludedTop3Score',CASE WHEN count(metric_score) > 0 THEN coalesce(sum(metric_score) FILTER (WHERE win_rn > 3), 0)::float8 END,
      'newThreadComments',(SELECT count(*)::int FROM current_items s JOIN roots r ON r.external_id=s.root WHERE s.kind='comment' AND r.root_ts >= ${boundary}),
      'oldThreadComments',(SELECT count(*)::int FROM current_items s JOIN roots r ON r.external_id=s.root WHERE s.kind='comment' AND r.root_ts < ${boundary}),
      'unlocatedRootComments',(SELECT count(*)::int FROM current_items s LEFT JOIN roots r ON r.external_id=s.root WHERE s.kind='comment' AND r.id IS NULL)
      )) summary,
      (SELECT version FROM revision) version,
      (SELECT jsonb_build_object(
        'posts',jsonb_build_object('observedDays',count(*) FILTER (WHERE "postCount">0),
          'latestPublishedAt',max(post_published),'latestFirstSeenAt',max(post_seen),'lateCount',coalesce(sum(post_late),0)),
        'comments',jsonb_build_object('observedDays',count(*) FILTER (WHERE "commentCount">0),
          'latestPublishedAt',max(comment_published),'latestFirstSeenAt',max(comment_seen),'lateCount',coalesce(sum(comment_late),0))
      ) FROM daily) supply,
      (SELECT result FROM activity WHERE day IS NULL) activity,
      ARRAY(SELECT (jsonb_build_object('day',d.day,'coverage',CASE WHEN daily.day IS NULL THEN 'unobserved' ELSE 'partial' END,
        'postCount',coalesce("postCount",0),'commentCount',coalesce("commentCount",0),'sumComments',"sumComments",
        'reportedPosts',coalesce("reportedPosts",0),'sumScore',"sumScore",'scoredPosts',coalesce("scoredPosts",0),'topScore',"topScore",
        'lateCount',coalesce(post_late+comment_late,0),'postLateCount',coalesce(post_late,0),
        'commentLateCount',coalesce(comment_late,0),'activity',result)
        || jsonb_build_object(
        'medianScore',"medianScore",'p90Score',"p90Score",
        'excludedTop1Score',do2.excl_top1,'excludedTop3Score',do2.excl_top3,
        'top3Posts',coalesce(do2.top3_posts,'[]'::jsonb),
        'uniqueAuthors',coalesce("uniqueAuthors",0),
        'newThreadComments',coalesce(ra.new_day,0),'oldThreadComments',coalesce(ra.old_day,0),
        'observedScoreDelta',op.delta,'observedScorePairs',coalesce(op.pairs,0)
        ))
        FROM (SELECT generate_series(date_trunc('day',${boundary} AT TIME ZONE 'UTC'),
          (${end}::timestamptz AT TIME ZONE 'UTC') - interval '1 microsecond',interval '1 day')::date AS day) d
        LEFT JOIN daily USING(day) LEFT JOIN daily_outliers do2 USING(day)
        LEFT JOIN reply_age ra USING(day) LEFT JOIN obs_pairs op USING(day)
        LEFT JOIN activity USING(day) ORDER BY d.day) trend,
      ARRAY(SELECT to_jsonb(tags) FROM tags ORDER BY count DESC,flair LIMIT 12) flairs,
      ARRAY(SELECT to_jsonb(heat) FROM heat ORDER BY dow,hour) AS "postingHeatmap",
      ARRAY(SELECT to_jsonb(authors) FROM authors) AS "topAuthors",
      ARRAY(SELECT to_jsonb(hot) FROM hot) AS "topPosts",
      ARRAY(SELECT jsonb_build_object('id', id, 'title', left(title, 300))
        FROM posts WHERE btrim(title)<>'' ORDER BY ts DESC,id LIMIT 200) AS titles,
      ARRAY(SELECT jsonb_build_object('id',h.id,'postId',h."postId",'title',h.title,'score',h.score,
        'excerpt',left(c.body_text,240),'sampleCount',t.replies)
        FROM (SELECT * FROM highlights ORDER BY score DESC, ts DESC, id LIMIT 5) h
        JOIN threads t ON t.id=h."postId" JOIN content c ON c.id=h.id
        ORDER BY h.score DESC,h.ts DESC,h.id) AS "commentHighlights"
    FROM posts`, scope.values);
  const { titles, trend: buckets, ...overview } = report;
  if (query.monitorId) {
    const [{ sourceIds }] = await loadMonitor(pool, actor, [query.monitorId]);
    const monScope = compileContentFilter(actor, { kinds: ['post'], availableOnly: true, timeBasis }, sourceIds, {}, false, visibility);
    const monFrom = `$${monScope.values.push(range.from)}::timestamptz`;
    const monTo = `$${monScope.values.push(range.to)}::timestamptz`;
    const subParam = `$${monScope.values.push(subreddit)}::text`;
    const { rows: [monCounts] } = await pool.query<{ intersection_posts: number; monitor_only_posts: number }>(
      sourceIds.length
        ? `WITH mon_posts AS (
             SELECT DISTINCT c.id, c.community_name FROM ${contentSourceTables}
             WHERE ${monScope.text} AND ${monScope.timeExpression} >= ${monFrom} AND ${monScope.timeExpression} < ${monTo}
           )
           SELECT
             count(*) FILTER (WHERE p.code='reddit' AND c_sub.community_name = ${subParam})::int AS intersection_posts,
             count(*) FILTER (WHERE NOT (p.code='reddit' AND coalesce(c_sub.community_name,'') = ${subParam}))::int AS monitor_only_posts
           FROM mon_posts c_sub JOIN content ct ON ct.id = c_sub.id JOIN source p ON p.id = ct.source_id`
        : `SELECT 0::int AS intersection_posts, 0::int AS monitor_only_posts`,
      sourceIds.length ? monScope.values : [],
    );
    const intersectionPosts = monCounts?.intersection_posts ?? 0;
    overview.summary.scopeReconciliation = {
      monitorId: query.monitorId,
      intersectionPosts,
      monitorOnlyPosts: monCounts?.monitor_only_posts ?? 0,
      communityOnlyPosts: Math.max(0, Number(overview.summary.postCount ?? 0) - intersectionPosts),
    };
  }
  const trend = buckets.filter((p: {coverage:string}) => p.coverage==='partial')
    .map(({day,postCount,commentCount,sumComments}: Point) =>
      ({day,postCount,commentCount,sumComments}));
  overview.activity ??= { threadCount: 0, ungrouped: 0, otherReplies: 0, top: [] };
  const states = await communityCollectionStates(pool,actor,[subreddit]);
  return { subreddit, collectionState: states.get(subreddit) ?? 'historical', window: { ...range, previousFrom, timeBasis }, ...overview, trend, buckets,
    discussion: recurringTopics(titles, subreddit) };
}
