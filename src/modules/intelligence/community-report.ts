import type { Pool } from 'pg';
import type { Actor } from '../../../packages/contracts/src/access';
import { contentVisibility } from '../collection/index';
import { compileContentFilter, contentSourceTables } from '../content/index';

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
      SELECT c.id, c.kind, c.external_id, c.title, c.author_handle, c.metric_comments, c.metric_score,
        CASE WHEN c.kind='comment' AND c.metric_score>0 THEN length(btrim(left(c.body_text,240))) >= 20 END AS substantive,
        CASE WHEN c.kind='comment' THEN
          jsonb_path_query_first(c.content_references, '$[*] ? (@.relation == "thread_root" && @.kind == "post").externalId') #>> '{}'
        END AS root,
        c.engagement_score, c.velocity_score, NULLIF(c.platform_details->>'flair','') flair,
        NULLIF(c.platform_details->>'subredditSubscribers','')::bigint members,
        c.created_at_source IS NULL fallback, ${scope.timeExpression} ts
      FROM ${contentSourceTables} WHERE ${scope.text}
    ), current_items AS MATERIALIZED (
      SELECT *, (ts AT TIME ZONE 'UTC')::date AS day FROM sample WHERE ts >= ${boundary}
    ), posts AS MATERIALIZED (SELECT * FROM current_items WHERE kind='post'),
    threads AS MATERIALIZED (
      SELECT p.id, count(*) AS replies
      FROM posts p JOIN current_items r ON r.root=p.external_id
      GROUP BY p.id
    ), highlights AS (
      SELECT DISTINCT ON (r.root) r.id, r.root, r.metric_score AS score, r.ts, p.id AS "postId", p.title
      FROM current_items r JOIN posts p ON p.external_id=r.root
      WHERE r.substantive AND lower(coalesce(r.author_handle,'')) <> 'automoderator'
      ORDER BY r.root, r.metric_score DESC, r.ts DESC, r.id
    ), daily AS (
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
      'postsWithReplies',(SELECT count(*) FROM threads),
      'replyAuthors',(SELECT count(DISTINCT author_handle) FROM current_items WHERE kind='comment'),
      'fallbackCount',(SELECT count(*) FROM current_items WHERE fallback),
      'latestAt',(SELECT max(ts) FROM current_items),
      'previousPosts',(SELECT count(*) FROM sample WHERE kind='post' AND ts < ${boundary}),
      'previousComments',(SELECT count(*) FROM sample WHERE kind='comment' AND ts < ${boundary})) summary,
      ARRAY(SELECT to_jsonb(daily) FROM daily ORDER BY day) trend,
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
  const { titles, ...overview } = report;
  return { subreddit, window: { ...range, previousFrom, timeBasis }, ...overview,
    discussion: recurringTopics(titles, subreddit) };
}
