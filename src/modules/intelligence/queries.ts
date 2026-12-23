import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { ContentPlatform } from "../../../packages/contracts/src/common";
import type { BatchMembership } from "../content/index";

export interface RawBucketStats {
  bucketAt: string;
  platform: ContentPlatform;
  postCount: number;
  commentCount: number;
  uniqueAuthors: number;
  sumScore: number;
  sumComments: number;
  sumViews: number;
  sumLikes: number;
  sumReposts: number;
  sumBookmarks: number;
  scoreSampleSize: number;
  commentsSampleSize: number;
  viewsSampleSize: number;
  likesSampleSize: number;
  engagementSampleSize: number;
  avgEngagementRate: number | null;
  engagementRateSampleSize: number;
  p90Engagement: number | null;
  medianScore?: number | null;
  p90Score?: number | null;
  excludedTop1Score?: number | null;
  repostCount?: number;
  intentCounts: Record<string, number>;
  topDomains: Array<{ domain: string; count: number; totalEngagement: number }>;
}

export interface MonitorPostRow {
  id: string;
  platform: ContentPlatform;
  kind: string;
  externalId: string;
  title: string | null;
  cleanExcerpt: string | null;
  url: string | null;
  publishedAt: string | null;
  authorHandle: string | null;
  authorDisplayName: string | null;
  authorAvatarUrl: string | null;
  authorVerified: boolean;
  authorFollowers: number | null;
  communityName: string | null;
  flair: string | null;
  externalDomain: string | null;
  intentTag: string | null;
  hashtags: string[];
  hasMedia: boolean;
  primaryMediaUrl: string | null;
  metricScore: number | null;
  metricComments: number | null;
  metricViews: number | null;
  metricLikes: number | null;
  metricReposts: number | null;
  metricBookmarks: number | null;
  upvoteRatio: number | null;
  engagementScore: number;
  discussionRatio: number;
  velocityScore: number;
  storedCommentCount: number;
  unavailableCommentCount: number;
  propagationRole: "original" | "self_thread" | "quote" | "repost" | null;
}

export interface AuthorDirectoryRow {
  platform: ContentPlatform;
  handle: string;
  displayName: string | null;
  avatarUrl: string | null;
  bio: string | null;
  location: string | null;
  verified: boolean;
  followersCount: number | null;
  followingCount: number | null;
  statusesCount: number | null;
  postCount: number;
  avgEngagement: number;
  avgComments: number;
  totalLikesOrScore: number;
  totalComments: number;
  totalReposts: number;
  totalBookmarks: number;
  totalViews: number;
  topCommunities: string[];
  lastSeenAt: string;
}

export interface CommunityMatrixRow {
  subreddit: string;
  subscribers: number | null;
  postCount: number;
  uniqueAuthors: number;
  avgScore: number;
  avgComments: number;
  avgDiscussionRatio: number;
  p90Engagement: number;
  totalScore: number;
  totalComments: number;
  latestPostAt: string | null;
}

function escapeLike(term: string) {
  return term.replace(/[\\%_]/g, "\\$&");
}

function buildOrderSql(sort?: string, alias = "c"): string {
  switch (sort) {
    case "score":
      return `${alias}.metric_score DESC NULLS LAST, COALESCE(${alias}.created_at_source, ${alias}.first_seen_at) DESC, ${alias}.id DESC`;
    case "comments":
      return `${alias}.metric_comments DESC NULLS LAST, COALESCE(${alias}.created_at_source, ${alias}.first_seen_at) DESC, ${alias}.id DESC`;
    case "views":
      return `${alias}.metric_views DESC NULLS LAST, COALESCE(${alias}.created_at_source, ${alias}.first_seen_at) DESC, ${alias}.id DESC`;
    case "newest":
      return `COALESCE(${alias}.created_at_source, ${alias}.first_seen_at) DESC, ${alias}.id DESC`;
    default:
      return `(${alias}.engagement_score + 0.5 * ${alias}.velocity_score) DESC, COALESCE(${alias}.created_at_source, ${alias}.first_seen_at) DESC, ${alias}.id DESC`;
  }
}

export async function queryScopedBucketStats(
  db: Pool | PoolClient,
  input: {
    sourceIds?: readonly string[];
    allowedSourceIds?: readonly string[] | null;
    from: Date;
    to: Date;
    bucketSize: "6h" | "1d";
    authorFilter?: string;
    platform?: ContentPlatform;
    subredditFilter?: string;
    visibility?: BatchMembership;
  },
): Promise<RawBucketStats[]> {
  if (input.sourceIds && !input.sourceIds.length) return [];
  const stepExpr = input.bucketSize === "6h"
    ? "date_bin('6 hours', ts, '2000-01-01 00:00:00+00'::timestamptz)"
    : "date_trunc('day', ts, 'UTC')";
  const values: unknown[] = [
    input.sourceIds ?? null,
    input.from.toISOString(),
    input.to.toISOString(),
    input.authorFilter?.toLowerCase() ?? null,
    input.subredditFilter?.toLowerCase() ?? null,
    input.allowedSourceIds ?? null,
    input.platform ?? null,
  ];
  const visSql = input.visibility
    ? ` AND ${input.visibility.contains((v) => `$${values.push(v)}`, "d.content_id")}`
    : "";

  const { rows } = await db.query<{
    bucket_at: Date;
    platform: ContentPlatform;
    post_count: number;
    comment_count: number;
    unique_authors: number;
    sum_score: string;
    sum_comments: string;
    sum_views: string;
    sum_likes: string;
    sum_reposts: string;
    sum_bookmarks: string;
    score_sample_size: number;
    comments_sample_size: number;
    views_sample_size: number;
    likes_sample_size: number;
    engagement_sample_size: number;
    avg_er: number | null;
    er_sample_size: number;
    p90_eng: number | null;
    median_score: number | null;
    p90_score: number | null;
    excluded_top1_score: number | null;
    repost_count: number;
    intent_counts: Record<string, number> | null;
    top_domains: Array<{ domain: string; count: number; totalEngagement: number }> | null;
  }>(
    `WITH scoped AS (
       SELECT
         c.kind,
         s.code AS platform,
         COALESCE(c.created_at_source, c.first_seen_at) AS ts,
         c.author_handle,
         c.external_domain,
         CASE WHEN c.kind = 'comment' AND c.metric_score > 0 THEN c.body_text END AS citation_text,
         c.intent_tag,
         c.metric_score IS NOT NULL AS has_score,
         c.metric_comments IS NOT NULL AS has_comments,
         c.metric_views IS NOT NULL AS has_views,
         c.metric_likes IS NOT NULL AS has_likes,
         (c.metric_score IS NOT NULL OR c.metric_likes IS NOT NULL OR c.metric_comments IS NOT NULL OR c.metric_reposts IS NOT NULL) AS has_engagement,
         COALESCE(c.metric_score, c.metric_likes) AS raw_score,
         (COALESCE((c.platform_details->>'isRepost')::boolean, FALSE)
           OR jsonb_path_exists(c.content_references, '$[*] ? (@.relation == "repost" || @.relation == "retweet")')) AS is_repost,
         COALESCE(c.metric_score, 0) AS metric_score,
         COALESCE(c.metric_comments, 0) AS metric_comments,
         COALESCE(c.metric_views, 0) AS metric_views,
         COALESCE(c.metric_likes, 0) AS metric_likes,
         COALESCE(c.metric_reposts, 0) AS metric_reposts,
         COALESCE(c.metric_bookmarks, 0) AS metric_bookmarks,
         c.engagement_score,
         ap.followers_count
       FROM content c
       JOIN source s ON s.id = c.source_id
       LEFT JOIN content_author_profile ap ON ap.platform_id = c.source_id AND ap.author_handle = c.author_handle
       WHERE c.availability = 'available'
         AND COALESCE(c.created_at_source, c.first_seen_at) >= $2
         AND COALESCE(c.created_at_source, c.first_seen_at) < $3
         AND ($4::text IS NULL OR c.author_handle = $4)
         AND ($5::text IS NULL OR c.community_name = $5)
         AND ($7::text IS NULL OR s.code = $7)
         AND EXISTS (
           SELECT 1 FROM content_discovery d WHERE d.content_id=c.id
             AND ($1::uuid[] IS NULL OR d.collection_source_id = ANY($1))
             AND ($6::uuid[] IS NULL OR d.collection_source_id = ANY($6))${visSql}
         )
     ),
     bucketed AS (
       SELECT ${stepExpr} AS bucket_at, *
       FROM scoped
     ),
     intents AS (
       SELECT bucket_at, platform, jsonb_object_agg(intent_tag, cnt) AS intent_counts
       FROM (
         SELECT bucket_at, platform, COALESCE(intent_tag, 'unknown') AS intent_tag, COUNT(*)::int AS cnt
         FROM bucketed
         WHERE kind <> 'comment'
         GROUP BY 1, 2, 3
       ) t
       GROUP BY 1, 2
     ),
     citations AS (
       SELECT bucket_at, platform, lower(regexp_replace(external_domain, '^www\\.', '', 'i')) AS domain, engagement_score
       FROM bucketed WHERE kind <> 'comment' AND external_domain IS NOT NULL
       UNION ALL
       SELECT b.bucket_at, b.platform, link.domain, b.engagement_score
       FROM bucketed b
       CROSS JOIN LATERAL (
         SELECT DISTINCT lower(regexp_replace(match[1], '^www\\.', '', 'i')) AS domain
         FROM regexp_matches(b.citation_text, 'https?://([a-z0-9][a-z0-9.-]*\\.[a-z]{2,63})(?![a-z0-9.@-])', 'gi') AS match
       ) link
       WHERE b.citation_text IS NOT NULL AND link.domain !~ '(^|\\.)(reddit\\.com|redd\\.it|x\\.com|twitter\\.com|t\\.co)$'
     ),
     domains AS (
       SELECT bucket_at, platform, jsonb_agg(jsonb_build_object('domain', domain, 'count', cnt, 'totalEngagement', total_eng)
         ORDER BY total_eng DESC, cnt DESC, domain) AS top_domains
       FROM (
         SELECT bucket_at, platform, domain, COUNT(*)::int AS cnt, ROUND(SUM(engagement_score)::numeric, 2)::float8 AS total_eng,
           ROW_NUMBER() OVER (PARTITION BY bucket_at, platform ORDER BY SUM(engagement_score) DESC, COUNT(*) DESC, domain) AS rn
         FROM citations
         GROUP BY 1, 2, 3
       ) d
       WHERE rn <= 10
       GROUP BY 1, 2
     ), totals AS (
       SELECT
         b.bucket_at,
         b.platform,
         COUNT(*) FILTER (WHERE b.kind <> 'comment')::int AS post_count,
         COUNT(*) FILTER (WHERE b.kind = 'comment')::int AS comment_count,
         COUNT(DISTINCT b.author_handle) FILTER (WHERE b.author_handle IS NOT NULL)::int AS unique_authors,
         COALESCE(SUM(b.metric_score) FILTER (WHERE b.kind <> 'comment'), 0)::text AS sum_score,
         COALESCE(SUM(b.metric_comments) FILTER (WHERE b.kind <> 'comment'), 0)::text AS sum_comments,
         COALESCE(SUM(b.metric_views) FILTER (WHERE b.kind <> 'comment'), 0)::text AS sum_views,
         COALESCE(SUM(b.metric_likes) FILTER (WHERE b.kind <> 'comment'), 0)::text AS sum_likes,
         COALESCE(SUM(b.metric_reposts) FILTER (WHERE b.kind <> 'comment'), 0)::text AS sum_reposts,
         COALESCE(SUM(b.metric_bookmarks) FILTER (WHERE b.kind <> 'comment'), 0)::text AS sum_bookmarks,
         COUNT(*) FILTER (WHERE b.kind <> 'comment' AND b.has_score)::int AS score_sample_size,
         COUNT(*) FILTER (WHERE b.kind <> 'comment' AND b.has_comments)::int AS comments_sample_size,
         COUNT(*) FILTER (WHERE b.kind <> 'comment' AND b.has_views)::int AS views_sample_size,
         COUNT(*) FILTER (WHERE b.kind <> 'comment' AND b.has_likes)::int AS likes_sample_size,
         COUNT(*) FILTER (WHERE b.kind <> 'comment' AND b.has_engagement)::int AS engagement_sample_size,
         AVG(
           CASE
             WHEN b.kind <> 'comment' AND COALESCE(NULLIF(b.metric_views, 0), NULLIF(b.followers_count, 0)) > 0
             THEN (b.metric_likes + b.metric_score + 2.0 * b.metric_comments + 2.0 * b.metric_reposts + 3.0 * b.metric_bookmarks)
                  / COALESCE(NULLIF(b.metric_views, 0), NULLIF(b.followers_count, 0))::float8
           END
         )::float8 AS avg_er,
         COUNT(*) FILTER (WHERE b.kind <> 'comment' AND COALESCE(NULLIF(b.metric_views, 0), NULLIF(b.followers_count, 0)) > 0)::int AS er_sample_size,
         PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY b.engagement_score) FILTER (WHERE b.kind <> 'comment')::float8 AS p90_eng,
         PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY b.raw_score) FILTER (WHERE b.kind <> 'comment' AND b.raw_score IS NOT NULL)::float8 AS median_score,
         PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY b.raw_score) FILTER (WHERE b.kind <> 'comment' AND b.raw_score IS NOT NULL)::float8 AS p90_score,
         (SUM(b.raw_score) FILTER (WHERE b.kind <> 'comment')
           - MAX(b.raw_score) FILTER (WHERE b.kind <> 'comment'))::float8 AS excluded_top1_score,
         COUNT(*) FILTER (WHERE b.kind <> 'comment' AND b.is_repost)::int AS repost_count
       FROM bucketed b
       GROUP BY b.bucket_at, b.platform
     )
     SELECT b.*, i.intent_counts, dm.top_domains
     FROM totals b
     LEFT JOIN intents i USING (bucket_at, platform)
     LEFT JOIN domains dm USING (bucket_at, platform)
     ORDER BY b.bucket_at ASC, b.platform ASC`,
    values,
  );

  return rows.map((r) => ({
    bucketAt: r.bucket_at.toISOString(),
    platform: r.platform,
    postCount: r.post_count,
    commentCount: r.comment_count,
    uniqueAuthors: r.unique_authors,
    sumScore: Number(r.sum_score),
    sumComments: Number(r.sum_comments),
    sumViews: Number(r.sum_views),
    sumLikes: Number(r.sum_likes),
    sumReposts: Number(r.sum_reposts),
    sumBookmarks: Number(r.sum_bookmarks),
    scoreSampleSize: r.score_sample_size,
    commentsSampleSize: r.comments_sample_size,
    viewsSampleSize: r.views_sample_size,
    likesSampleSize: r.likes_sample_size,
    engagementSampleSize: r.engagement_sample_size,
    avgEngagementRate: r.avg_er,
    engagementRateSampleSize: r.er_sample_size,
    p90Engagement: r.p90_eng,
    medianScore: r.median_score,
    p90Score: r.p90_score,
    excludedTop1Score: r.excluded_top1_score,
    repostCount: r.repost_count,
    intentCounts: r.intent_counts ?? {},
    topDomains: r.top_domains ?? [],
  }));
}

// Discovery attribution counts a post once per label; text attribution matches
// literal substrings on the deduplicated post, including overlapping labels.
export async function queryMonitorMentions(
  db: Pool | PoolClient,
  input: {
    sourceIds: readonly string[];
    allowedSourceIds: readonly string[] | null;
    from: Date;
    to: Date;
    labels: string[];
    monitorId?: string;
    visibility: BatchMembership;
  },
) {
  const values: unknown[] = [input.sourceIds, input.allowedSourceIds, input.from, input.to];
  const visible = input.visibility.contains(v => `$${values.push(v)}`, "d.content_id");
  const discovery = `d.collection_source_id=ANY($1::uuid[])
    AND ($2::uuid[] IS NULL OR d.collection_source_id=ANY($2)) AND ${visible}`;
  const posts = `c.availability='available' AND c.kind<>'comment'
    AND COALESCE(c.created_at_source,c.first_seen_at)>=$3
    AND COALESCE(c.created_at_source,c.first_seen_at)<$4`;
  const engagement = `COALESCE(c.metric_score,0)::bigint + COALESCE(c.metric_likes,0)
    + 2::bigint * COALESCE(c.metric_comments,0) + 2::bigint * COALESCE(c.metric_reposts,0)`;
  const sql = input.monitorId
    ? `WITH attributed AS (
         SELECT DISTINCT ms.target_label AS label, d.content_id
         FROM intel_monitor_source ms JOIN content_discovery d ON d.collection_source_id=ms.collection_source_id
         WHERE ms.monitor_id=$${values.push(input.monitorId)} AND ms.target_label=ANY($${values.push(input.labels)}::text[])
           AND ${discovery}
       )
       SELECT a.label, COUNT(*)::int AS mentions, SUM(${engagement})::float8 AS engagement
       FROM attributed a JOIN content c ON c.id=a.content_id WHERE ${posts} GROUP BY a.label`
    : `WITH posts AS MATERIALIZED (
         SELECT LOWER(COALESCE(c.title,'') || ' ' || COALESCE(c.body_text,'')) AS body, ${engagement} AS engagement
         FROM content c WHERE ${posts}
           AND EXISTS (SELECT 1 FROM content_discovery d WHERE d.content_id=c.id AND ${discovery})
       )
       SELECT k.label, COUNT(*)::int AS mentions, SUM(p.engagement)::float8 AS engagement
       FROM posts p JOIN unnest($${values.push(input.labels)}::text[], $${values.push(input.labels.map(l => l.toLowerCase()))}::text[])
         AS k(label, term) ON strpos(p.body, k.term)>0 GROUP BY k.label`;
  const { rows } = await db.query<{ label: string; mentions: number; engagement: number }>(sql, values);
  return new Map(rows.map(row => [row.label, row]));
}

export async function queryScopedTextSamples(
  db: Pool | PoolClient,
  sourceIds: readonly string[],
  from: Date,
  to: Date,
  limit = 250,
  visibility?: BatchMembership,
  community?: string,
): Promise<Array<{ title: string | null; excerpt: string | null; hashtags: string[] }>> {
  if (!sourceIds.length) return [];
  const values: unknown[] = [sourceIds, from.toISOString(), to.toISOString(), limit, community ?? null];
  const visSql = visibility
    ? ` AND ${visibility.contains((v) => `$${values.push(v)}`, "d.content_id")}`
    : "";
  const { rows } = await db.query<{ title: string | null; clean_excerpt: string | null; hashtags: string[] }>(
    `SELECT c.title, c.clean_excerpt, c.hashtags
     FROM content c
     WHERE c.availability = 'available'
       AND c.kind <> 'comment'
       AND ($5::text IS NULL OR c.community_name=$5)
       AND COALESCE(c.created_at_source, c.first_seen_at) >= $2
       AND COALESCE(c.created_at_source, c.first_seen_at) < $3
       AND EXISTS (SELECT 1 FROM content_discovery d WHERE d.content_id=c.id
         AND d.collection_source_id = ANY($1::uuid[])${visSql})
     ORDER BY c.id
     LIMIT $4`,
    values,
  );
  return rows.map((r) => ({ title: r.title, excerpt: r.clean_excerpt, hashtags: r.hashtags ?? [] }));
}

function mapMonitorPostMetrics(r: import("pg").QueryResultRow) {
  return {
    metricScore: r.metric_score ?? null,
    metricComments: r.metric_comments ?? null,
    metricViews: optInt(r.metric_views),
    metricLikes: r.metric_likes ?? null,
    metricReposts: r.metric_reposts ?? null,
    metricBookmarks: r.metric_bookmarks ?? null,
    upvoteRatio: r.upvote_ratio ?? null,
    engagementScore: Number(r.engagement_score ?? 0),
    discussionRatio: Number(r.discussion_ratio ?? 0),
    velocityScore: Number(r.velocity_score ?? 0),
  };
}

function inferMonitorPropagationRole(r: import("pg").QueryResultRow): MonitorPostRow["propagationRole"] {
  const refs = Array.isArray(r.content_references)
    ? (r.content_references as Array<{ relation?: string; externalId?: string; authorHandle?: string }>)
    : [];
  if (Boolean(r.platform_details?.isRepost) || refs.some((x) => x.relation === "repost" || x.relation === "retweet")) {
    return "repost";
  }
  if (Boolean(r.platform_details?.isQuote) || refs.some((x) => x.relation === "quote" || x.relation === "quoted")) {
    return "quote";
  }
  if (
    r.platform === "x" &&
    refs.some(
      (x) =>
        (x.relation === "reply_to" || x.relation === "in_reply_to" || x.relation === "thread_root") &&
        x.externalId &&
        x.externalId !== r.external_id &&
        (!x.authorHandle || x.authorHandle.toLowerCase() === String(r.author_handle ?? "").toLowerCase()),
    )
  ) {
    return "self_thread";
  }
  return "original";
}

function mapMonitorPostRow(r: import("pg").QueryResultRow): MonitorPostRow {
  const storedCommentCount = Number(r.stored_comment_count ?? 0);
  const removedCommentCount = Number(r.removed_comment_count ?? 0);
  const unavailableCommentCount = Math.max(
    removedCommentCount,
    r.metric_comments != null ? Math.max(0, Number(r.metric_comments) - storedCommentCount) : 0,
  );
  return {
    id: r.id,
    platform: r.platform,
    kind: r.kind,
    externalId: r.external_id,
    title: r.title ?? null,
    cleanExcerpt: r.clean_excerpt ?? null,
    url: r.permalink ?? r.url ?? null,
    publishedAt: r.created_at_source instanceof Date ? r.created_at_source.toISOString() : null,
    authorHandle: r.author_handle ?? null,
    authorDisplayName: r.author_display_name ?? null,
    authorAvatarUrl: r.author_avatar_url ?? null,
    authorVerified: Boolean(r.author_verified),
    authorFollowers: optInt(r.author_followers_count),
    communityName: r.community_name ?? null,
    flair: r.platform_details?.flair ?? null,
    externalDomain: r.external_domain ?? null,
    intentTag: r.intent_tag ?? null,
    hashtags: Array.isArray(r.hashtags) ? r.hashtags : [],
    hasMedia: Boolean(r.has_media),
    primaryMediaUrl: r.primary_media_url ?? null,
    ...mapMonitorPostMetrics(r),
    storedCommentCount,
    unavailableCommentCount,
    propagationRole: inferMonitorPropagationRole(r),
  };
}

export async function queryMonitorPosts(
  db: Pool | PoolClient,
  actor: Actor,
  input: {
    sourceIds?: readonly string[];
    from: Date;
    to: Date;
    platform?: ContentPlatform;
    intent?: string;
    community?: string;
    author?: string;
    domain?: string;
    sort?: string;
    limit: number;
    offset: number;
    visibility?: BatchMembership;
  },
): Promise<{ items: MonitorPostRow[]; totalCount: number }> {
  if (input.sourceIds && !input.sourceIds.length) return { items: [], totalCount: 0 };
  const orderSql = buildOrderSql(input.sort);
  const values: unknown[] = [
    input.sourceIds ?? null,
    actor.allowedSourceIds,
    input.from.toISOString(),
    input.to.toISOString(),
    input.platform ?? null,
    input.intent ?? null,
    input.community?.toLowerCase() ?? null,
    input.author?.toLowerCase() ?? null,
    input.domain?.toLowerCase() ?? null,
    input.limit,
    input.offset,
  ];
  const visSql = input.visibility
    ? ` AND ${input.visibility.contains((v) => `$${values.push(v)}`, "d.content_id")}`
    : "";
  const { rows } = await db.query(
    `WITH page AS (
       SELECT c.id, s.code AS platform, COUNT(*) OVER()::int AS full_count
       FROM content c
       JOIN source s ON s.id = c.source_id
       WHERE c.availability = 'available'
         AND EXISTS (
           SELECT 1 FROM content_discovery d WHERE d.content_id=c.id
             AND ($1::uuid[] IS NULL OR d.collection_source_id = ANY($1))
             AND ($2::uuid[] IS NULL OR d.collection_source_id = ANY($2))${visSql}
         )
         AND c.kind <> 'comment'
         AND COALESCE(c.created_at_source, c.first_seen_at) >= $3
         AND COALESCE(c.created_at_source, c.first_seen_at) < $4
         AND ($5::text IS NULL OR s.code = $5)
         AND ($6::text IS NULL OR c.intent_tag = $6)
         AND ($7::text IS NULL OR c.community_name = $7)
         AND ($8::text IS NULL OR c.author_handle = $8)
         AND ($9::text IS NULL OR c.external_domain = $9)
       ORDER BY ${orderSql}
       LIMIT $10 OFFSET $11
     )
     SELECT page.*, p.kind, p.external_id, p.title, p.clean_excerpt, p.permalink, p.url, p.created_at_source,
       p.author_handle, p.community_name, p.platform_details, p.external_domain, p.intent_tag, p.hashtags,
       p.has_media, p.primary_media_url, p.content_references, p.metric_score, p.metric_comments, p.metric_views,
       p.metric_likes, p.metric_reposts, p.metric_bookmarks, p.upvote_ratio, p.engagement_score, p.discussion_ratio,
       p.velocity_score, ap.display_name AS author_display_name, ap.avatar_url AS author_avatar_url,
       COALESCE(ap.verified, FALSE) AS author_verified, ap.followers_count AS author_followers_count,
       COALESCE(rc.stored_comments, 0)::int AS stored_comment_count,
       COALESCE(rc.removed_comments, 0)::int AS removed_comment_count
     FROM page JOIN content p ON p.id=page.id
     LEFT JOIN content_author_profile ap ON ap.platform_id=p.source_id AND ap.author_handle=p.author_handle
     LEFT JOIN LATERAL (
       SELECT
         COUNT(DISTINCT cm.id) FILTER (WHERE cm.availability = 'available')::int AS stored_comments,
         COUNT(DISTINCT cm.id) FILTER (WHERE cm.availability <> 'available')::int AS removed_comments
       FROM content cm
       JOIN content_discovery d ON d.content_id = cm.id
       WHERE cm.source_id = p.source_id
         AND cm.kind = 'comment'
         AND cm.content_references @> jsonb_build_array(jsonb_build_object('externalId', p.external_id, 'relation', 'thread_root'))
         AND ($1::uuid[] IS NULL OR d.collection_source_id = ANY($1))
         AND ($2::uuid[] IS NULL OR d.collection_source_id = ANY($2))${visSql}
     ) rc ON TRUE
     ORDER BY ${buildOrderSql(input.sort, "p")}`,
    values,
  );
  const totalCount = Number(rows[0]?.full_count ?? 0);
  const items: MonitorPostRow[] = rows.map(mapMonitorPostRow);
  return { items, totalCount };
}

const optInt = (v: unknown): number | null => (v != null ? Number(v) : null);

function mapAuthorDirectoryRow(r: import("pg").QueryResultRow): AuthorDirectoryRow {
  return {
    platform: r.platform,
    handle: r.author_handle,
    displayName: r.display_name ?? null,
    avatarUrl: r.avatar_url ?? null,
    bio: r.bio ?? null,
    location: r.location ?? null,
    verified: Boolean(r.verified),
    followersCount: optInt(r.followers_count),
    followingCount: optInt(r.following_count),
    statusesCount: optInt(r.statuses_count),
    postCount: r.post_count,
    avgEngagement: Number(r.avg_eng ?? 0),
    avgComments: Number(r.avg_comments ?? 0),
    totalLikesOrScore: Number(r.total_primary ?? 0),
    totalViews: Number(r.total_views ?? 0),
    totalComments: Number(r.total_comments ?? 0),
    totalReposts: Number(r.total_reposts ?? 0),
    totalBookmarks: Number(r.total_bookmarks ?? 0),
    topCommunities: Array.isArray(r.communities) ? r.communities.slice(0, 8) : [],
    lastSeenAt: r.last_seen_at.toISOString(),
  };
}

export async function queryAuthorDirectory(
  db: Pool | PoolClient,
  actor: Actor,
  input: {
    platform?: "reddit" | "x";
    sourceIds?: readonly string[];
    search?: string;
    community?: string;
    handle?: string;
    sort?: "followers" | "engagement" | "posts";
    from?: Date;
    to?: Date;
    limit: number;
    visibility?: BatchMembership;
  },
): Promise<AuthorDirectoryRow[]> {
  if (input.sourceIds && !input.sourceIds.length) return [];
  const searchPattern = input.search ? `%${escapeLike(input.search.toLowerCase())}%` : null;
  const orderSql = input.sort === "posts"
    ? "post_count DESC, avg_eng DESC"
    : input.sort === "engagement"
      ? "avg_eng DESC, ap.followers_count DESC NULLS LAST"
      : "ap.followers_count DESC NULLS LAST, avg_eng DESC";
  const values: unknown[] = [
    actor.allowedSourceIds,
    input.sourceIds ?? null,
    input.platform ?? null,
    searchPattern,
    input.limit,
    input.handle ?? null,
    input.from?.toISOString() ?? null,
    input.to?.toISOString() ?? null,
    input.community ?? null,
  ];
  const visSql = input.visibility
    ? ` AND ${input.visibility.contains((v) => `$${values.push(v)}`, "d.content_id")}`
    : "";

  const { rows } = await db.query(
    `WITH visible_posts AS (
       SELECT
         c.source_id AS platform_id,
         c.author_handle,
         c.community_name,
         c.engagement_score,
         COALESCE(c.metric_comments, 0) AS metric_comments,
         COALESCE(c.metric_score, c.metric_likes, 0) AS primary_metric,
         COALESCE(c.metric_views, 0) AS metric_views,
         COALESCE(c.metric_reposts, 0) AS metric_reposts,
         COALESCE(c.metric_bookmarks, 0) AS metric_bookmarks
       FROM content c
       WHERE c.availability = 'available'
         AND c.kind <> 'comment'
         AND c.author_handle IS NOT NULL
         AND ($6::text IS NULL OR c.author_handle = $6)
         AND ($7::timestamptz IS NULL OR COALESCE(c.created_at_source, c.first_seen_at) >= $7)
         AND ($8::timestamptz IS NULL OR COALESCE(c.created_at_source, c.first_seen_at) < $8)
         AND ($9::text IS NULL OR c.community_name=$9)
         AND EXISTS (SELECT 1 FROM content_discovery d WHERE d.content_id=c.id
           AND ($1::uuid[] IS NULL OR d.collection_source_id = ANY($1))
           AND ($2::uuid[] IS NULL OR d.collection_source_id = ANY($2))${visSql})
     ),
     agg AS (
       SELECT
         platform_id,
         author_handle,
         COUNT(*)::int AS post_count,
         ROUND(AVG(engagement_score)::numeric, 2)::float8 AS avg_eng,
         ROUND(AVG(metric_comments)::numeric, 2)::float8 AS avg_comments,
         SUM(primary_metric)::bigint AS total_primary,
         SUM(metric_views)::bigint AS total_views,
         SUM(metric_comments)::bigint AS total_comments,
         SUM(metric_reposts)::bigint AS total_reposts,
         SUM(metric_bookmarks)::bigint AS total_bookmarks,
         ARRAY_REMOVE(ARRAY_AGG(DISTINCT community_name), NULL) AS communities
       FROM visible_posts
       GROUP BY 1, 2
     )
     SELECT
       s.code AS platform,
       ap.author_handle,
       ap.display_name,
       ap.avatar_url,
       ap.bio,
       ap.location,
       ap.verified,
       ap.followers_count,
       ap.following_count,
       ap.statuses_count,
       ap.last_seen_at,
       agg.post_count,
       agg.avg_eng,
       agg.avg_comments,
       agg.total_primary,
       agg.total_views,
       agg.total_comments,
       agg.total_reposts,
       agg.total_bookmarks,
       agg.communities
     FROM content_author_profile ap
     JOIN source s ON s.id = ap.platform_id
     JOIN agg ON agg.platform_id = ap.platform_id AND agg.author_handle = ap.author_handle
     WHERE ($3::text IS NULL OR s.code = $3)
       AND ($4::text IS NULL OR ap.author_handle LIKE $4 ESCAPE '\\' OR LOWER(COALESCE(ap.display_name, '')) LIKE $4 ESCAPE '\\')
     ORDER BY ${orderSql}, ap.author_handle ASC
     LIMIT $5`,
    values,
  );

  return rows.map(mapAuthorDirectoryRow);
}

export async function queryCommunityMatrix(
  db: Pool | PoolClient,
  actor: Actor,
  input: {
    sourceIds?: readonly string[];
    from: Date;
    to: Date;
    sort?: "heat" | "posts" | "comments" | "rising" | "consistent" | "controversial";
    community?: string;
    limit: number;
    visibility?: BatchMembership;
  },
): Promise<CommunityMatrixRow[]> {
  if (input.sourceIds && !input.sourceIds.length) return [];
  const orderSql = input.sort === "posts"
    ? "post_count DESC, avg_score DESC"
    : input.sort === "comments"
      ? "total_comments DESC, p90_eng DESC"
      : input.sort === "rising"
        ? "rising_delta DESC, post_count DESC"
        : input.sort === "consistent"
          ? "active_days DESC, unique_authors DESC, post_count DESC"
          : input.sort === "controversial"
            ? "controversy_score DESC NULLS LAST, total_comments DESC"
            : "p90_eng DESC, total_comments DESC";
  const midpoint = new Date((input.from.getTime() + input.to.getTime()) / 2).toISOString();
  const values: unknown[] = [
    actor.allowedSourceIds,
    input.sourceIds ?? null,
    input.from.toISOString(),
    input.to.toISOString(),
    input.limit,
    input.community ?? null,
    midpoint,
  ];
  const visSql = input.visibility
    ? ` AND ${input.visibility.contains((v) => `$${values.push(v)}`, "d.content_id")}`
    : "";

  const { rows } = await db.query(
    `WITH scoped AS (
       SELECT
         c.community_name,
         c.author_handle,
         c.metric_score AS raw_score,
         c.metric_comments AS raw_comments,
         c.upvote_ratio,
         c.engagement_score,
         c.discussion_ratio,
         NULLIF(c.platform_details->>'subredditSubscribers', '')::bigint AS subscribers,
         COALESCE(c.created_at_source, c.first_seen_at) AS ts
       FROM content c
       JOIN source s ON s.id = c.source_id
       WHERE s.code = 'reddit'
         AND c.availability = 'available'
         AND c.kind = 'post'
         AND c.community_name IS NOT NULL
         AND ($6::text IS NULL OR c.community_name=$6)
         AND COALESCE(c.created_at_source, c.first_seen_at) >= $3
         AND COALESCE(c.created_at_source, c.first_seen_at) < $4
         AND EXISTS (SELECT 1 FROM content_discovery d WHERE d.content_id=c.id
           AND ($1::uuid[] IS NULL OR d.collection_source_id = ANY($1))
           AND ($2::uuid[] IS NULL OR d.collection_source_id = ANY($2))${visSql})
     )
     SELECT
       community_name AS subreddit,
       MAX(subscribers) AS subscribers,
       COUNT(*)::int AS post_count,
       COUNT(DISTINCT author_handle) FILTER (WHERE author_handle IS NOT NULL)::int AS unique_authors,
       COALESCE(ROUND(AVG(raw_score)::numeric, 2), 0)::float8 AS avg_score,
       COALESCE(ROUND(AVG(raw_comments)::numeric, 2), 0)::float8 AS avg_comments,
       COALESCE(ROUND(AVG(discussion_ratio)::numeric, 3), 0)::float8 AS avg_discussion_ratio,
       PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY engagement_score)::float8 AS p90_eng,
       COALESCE(SUM(raw_score), 0)::bigint AS total_score,
       COALESCE(SUM(raw_comments), 0)::bigint AS total_comments,
       (COUNT(*) FILTER (WHERE ts >= $7::timestamptz) - COUNT(*) FILTER (WHERE ts < $7::timestamptz))::int AS rising_delta,
       COUNT(DISTINCT (ts AT TIME ZONE 'UTC')::date)::int AS active_days,
       AVG(CASE
         WHEN upvote_ratio IS NOT NULL THEN (1.0 - ABS(upvote_ratio - 0.5) * 2.0)
         ELSE LEAST(1.0, COALESCE(raw_comments, 0)::float8 / GREATEST(COALESCE(raw_score, 0) + 5, 1))
       END)::float8 AS controversy_score,
       MAX(ts) AS latest_post_at
     FROM scoped
     GROUP BY community_name
     ORDER BY ${orderSql}, community_name ASC
     LIMIT $5`,
    values,
  );

  return rows.map((r) => ({
    subreddit: r.subreddit,
    subscribers: r.subscribers !== null && r.subscribers !== undefined ? Number(r.subscribers) : null,
    postCount: r.post_count,
    uniqueAuthors: r.unique_authors,
    avgScore: Number(r.avg_score ?? 0),
    avgComments: Number(r.avg_comments ?? 0),
    avgDiscussionRatio: Number(r.avg_discussion_ratio ?? 0),
    p90Engagement: Number(r.p90_eng ?? 0),
    totalScore: Number(r.total_score ?? 0),
    totalComments: Number(r.total_comments ?? 0),
    latestPostAt: r.latest_post_at instanceof Date ? r.latest_post_at.toISOString() : null,
  }));
}

export async function queryCommunityBreakdowns(
  db: Pool | PoolClient,
  actor: Actor,
  subreddit: string,
  from: Date,
  to: Date,
  options?: { sourceIds?: readonly string[]; visibility?: BatchMembership },
): Promise<{
  flairs: Array<{ flair: string; count: number; avgScore: number }>;
  postingHeatmap: Array<{ dow: number; hour: number; count: number; avgEngagement: number }>;
}> {
  if (options?.sourceIds && !options.sourceIds.length) {
    return { flairs: [], postingHeatmap: [] };
  }
  const cleanSub = subreddit.replace(/^r\//i, "").toLowerCase();
  const values: unknown[] = [
    cleanSub,
    from.toISOString(),
    to.toISOString(),
    actor.allowedSourceIds,
    options?.sourceIds ?? null,
  ];
  const visSql = options?.visibility
    ? ` AND ${options.visibility.contains((v) => `$${values.push(v)}`, "d.content_id")}`
    : "";
  const baseFilter = `
    SELECT
      COALESCE(NULLIF(c.platform_details->>'flair', ''), 'Unflaired') AS flair,
      COALESCE(c.metric_score, 0) AS score,
      c.engagement_score,
      EXTRACT(DOW FROM COALESCE(c.created_at_source, c.first_seen_at) AT TIME ZONE 'UTC')::int AS dow,
      EXTRACT(HOUR FROM COALESCE(c.created_at_source, c.first_seen_at) AT TIME ZONE 'UTC')::int AS hour
    FROM content c
    JOIN source s ON s.id = c.source_id
    WHERE s.code = 'reddit'
      AND c.availability = 'available'
      AND c.kind = 'post'
      AND c.community_name = $1
      AND COALESCE(c.created_at_source, c.first_seen_at) >= $2
      AND COALESCE(c.created_at_source, c.first_seen_at) < $3
      AND EXISTS (SELECT 1 FROM content_discovery d WHERE d.content_id=c.id
        AND ($4::uuid[] IS NULL OR d.collection_source_id = ANY($4))
        AND ($5::uuid[] IS NULL OR d.collection_source_id = ANY($5))${visSql})
  `;
  const { rows: [result] } = await db.query(
    `WITH posts AS MATERIALIZED (${baseFilter})
     SELECT (SELECT json_agg(f ORDER BY f.count DESC, f."avgScore" DESC, f.flair) FROM (
       SELECT flair, COUNT(*)::int AS count, ROUND(AVG(score)::numeric, 1)::float8 AS "avgScore"
       FROM posts GROUP BY flair ORDER BY count DESC, "avgScore" DESC, flair LIMIT 12
     ) f) AS flairs,
     (SELECT json_agg(h ORDER BY h.dow, h.hour) FROM (
       SELECT dow, hour, COUNT(*)::int AS count, ROUND(AVG(engagement_score)::numeric, 2)::float8 AS "avgEngagement"
       FROM posts GROUP BY dow, hour
     ) h) AS heatmap`, values,
  );
  return { flairs: result.flairs ?? [], postingHeatmap: result.heatmap ?? [] };
}
