import { readContentRevision, scoreObservation, type BatchMembership } from "../content/index";
import { SwrCache } from "../../shared/swr-cache";
import { groupStories } from "./story-groups";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { ChannelScope, ContentPlatform } from "../../../packages/contracts/src/common";
import type { ContentCardLayout, ContentIntentTag } from "../../../packages/contracts/src/content";

export interface FeedCandidateRow {
  id: string;
  platformId: string;
  platform: ContentPlatform;
  kind: string;
  externalId: string;
  title: string | null;
  cleanExcerpt: string | null;
  url: string | null;
  language: string | null;
  publishedAt: string | null;
  firstFetchedAt: string;
  sourceId: string;
  sourceLabel: string;
  sourceTier: "T1" | "T1_5" | "T2";
  sourceGroup: string | null;
  sourceLane: string;
  readingMinutes?: number;
  publisher?: string;
  readerType?: string;
  gaming?: boolean;
  dailyFrequency?: number;
  completeness?: string;
  readerPolicy?: string;
  communityName: string | null;
  flair: string | null;
  cardLayout: ContentCardLayout;
  intentTag: ContentIntentTag | null;
  hashtags: string[];
  hasMedia: boolean;
  primaryMediaUrl: string | null;
  externalDomain: string | null;
  media: Array<{
    type: "image" | "video" | "audio" | "link";
    url: string;
    previewUrl: string | null;
    width?: number | null;
    height?: number | null;
    altText?: string | null;
  }>;
  author: {
    handle: string;
    displayName: string | null;
    avatarUrl: string | null;
    verified: boolean;
    followersCount: number | null;
  } | null;
  metricScore: number | null;
  metricComments: number | null;
  metricViews: number | null;
  metricLikes: number | null;
  metricReposts: number | null;
  upvoteRatio: number | null;
  engagementScore: number;
  discussionRatio: number;
  velocityScore: number;
  corroborationCount: number;
}

export interface PlatformEngagementBaseline {
  platform: ContentPlatform;
  p50: number;
  p75: number;
  p90: number;
  max: number;
}

export interface TopCommentPreview {
  author: string;
  text: string;
  score: number | null;
}

export interface ContentDimensionSummary {
  id: string;
  sourceId: string | null;
  platform: ContentPlatform;
  sourceGroup: string | null;
  authorHandle: string | null;
  communityName: string | null;
}

function mapAuthor(row: import("pg").QueryResultRow): FeedCandidateRow["author"] {
  const handle = typeof row.author_handle === "string" && row.author_handle ? row.author_handle : row.author_fallback;
  if (!handle) return null;
  const followers = row.author_followers_count;
  return {
    handle: String(handle),
    displayName: row.author_display_name ?? row.author_json_name ?? null,
    avatarUrl: row.author_avatar_url ?? row.author_json_avatar ?? null,
    verified: Boolean(row.author_verified),
    followersCount: followers != null ? Number(followers) : null,
  };
}

function mapMetrics(row: import("pg").QueryResultRow) {
  return {
    metricScore: row.metric_score ?? null,
    metricComments: row.metric_comments ?? null,
    metricViews: row.metric_views != null ? Number(row.metric_views) : null,
    metricLikes: row.metric_likes ?? null,
    metricReposts: row.metric_reposts ?? null,
    upvoteRatio: row.upvote_ratio ?? null,
    engagementScore: Number(row.engagement_score ?? 0),
    discussionRatio: Number(row.discussion_ratio ?? 0),
    velocityScore: Number(row.velocity_score ?? 0),
  };
}

function mapMedia(raw: unknown): FeedCandidateRow["media"] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 4).map((m: Record<string, unknown>) => ({
    type: (m.type as "image" | "video" | "audio" | "link") ?? "link",
    url: String(m.url ?? ""),
    previewUrl: typeof m.previewUrl === "string" ? m.previewUrl : null,
    ...(typeof m.width === "number" && Number.isInteger(m.width) && m.width > 0 ? { width: m.width } : {}),
    ...(typeof m.height === "number" && Number.isInteger(m.height) && m.height > 0 ? { height: m.height } : {}),
    ...(typeof m.altText === "string" && m.altText.trim() ? { altText: m.altText.trim() } : {}),
  }));
}

function mapCandidateRow(row: import("pg").QueryResultRow): FeedCandidateRow {
  return {
    id: row.id,
    platformId: row.platform_id,
    platform: row.platform,
    kind: row.kind,
    externalId: row.external_id,
    title: row.title ?? null,
    cleanExcerpt: row.clean_excerpt ?? null,
    url: row.permalink ?? row.url ?? null,
    language: row.language ?? null,
    publishedAt: row.created_at_source instanceof Date ? row.created_at_source.toISOString() : null,
    firstFetchedAt: row.first_seen_at.toISOString(),
    sourceId: row.collection_source_id,
    sourceLabel: row.source_label,
    readingMinutes:row.reading_minutes ?? undefined,
    publisher: row.reader_publisher ?? undefined, readerType:row.reader_type ?? undefined,
    gaming:row.gaming, dailyFrequency:Number(row.posts14 ?? 0)/14, completeness:row.completeness,
    sourceTier: row.source_tier,
    sourceGroup: row.source_group ?? null,
    sourceLane: row.feed_lane ?? "discussion",
    readerPolicy: row.reader_policy ?? 'primary',
    communityName: row.community_name ?? null,
    flair: row.flair ?? null,
    cardLayout: row.card_layout ?? "compact_signal",
    intentTag: row.intent_tag ?? null,
    hashtags: Array.isArray(row.hashtags) ? row.hashtags : [],
    hasMedia: Boolean(row.has_media),
    primaryMediaUrl: row.primary_media_url ?? null,
    externalDomain: row.external_domain ?? null,
    media: mapMedia(row.content_media),
    author: mapAuthor(row),
    ...mapMetrics(row),
    corroborationCount: 1,
  };
}

// The feed always uses public visibility. Intersect narrow time and source
// indexes before reading bodies or probing privacy for each discovery.
function feedDiscoveries(window: string, lanes: string) {
  return `recent AS MATERIALIZED (
    SELECT c.id FROM content c
    WHERE c.availability='available' AND c.kind IN ('post','article') AND ${window}
  ), eligible AS MATERIALIZED (
    SELECT d.content_id,d.collection_source_id FROM recent r
    JOIN content_discovery d ON d.content_id=r.id
    JOIN collection_source cs ON cs.id=d.collection_source_id
    WHERE cs.state='active' AND cs.feed_lane = ANY(${lanes})
      AND ($1::uuid[] IS NULL OR cs.id = ANY($1))
  )`;
}

// Keep both the private-batch veto and the cross-source embargo correlated
// to the selected IDs. Pulling the embargo up scans every discovery again.
function feedVisibility(visibility: BatchMembership | undefined, values: unknown[]) {
  return visibility ? ` AND (SELECT ${visibility.contains(v => `$${values.push(v)}`, "d.content_id")})` : "";
}

export async function queryFeedCandidates(
  pool: Pool | PoolClient,
  actor: Actor,
  input: {
    lookbackHours: number;
    limit: number;
    asOf?: Date;
    seed?: string;
    contentIds?: string[];
    readerPolicy?: string;
    lens?: 'longread'|'cross-domain'|'discussion'|'chinese'|'visual';
    editorial?: boolean;
    topic?: string;
    platform?: ContentPlatform;
    channelScope?: ChannelScope;
    language?: string;
    includeNews: boolean;
    followingUserId?: string;
    excludeContentIds?: string[];
    mutedSourceIds?: string[];
    mutedAuthors?: string[];
    mutedKeywords?: string[];
    visibility?: BatchMembership;
  },
): Promise<FeedCandidateRow[]> {
  const lanes = input.includeNews ? ["discussion", "release", "news"] : ["discussion", "release"];
  const excludeIds = input.excludeContentIds ?? [];
  const mutedSources = input.mutedSourceIds ?? [];
  const mutedAuthors = input.mutedAuthors ?? [];
  const mutedPatterns = (input.mutedKeywords ?? [])
    .map((kw) => kw.trim().toLowerCase())
    .filter(Boolean)
    .map((kw) => `%${kw.replace(/[\\%_]/g, "\\$&")}%`);

  const values: unknown[] = [
    actor.allowedSourceIds,
    lanes,
    input.lookbackHours,
    excludeIds,
    mutedSources,
    mutedAuthors,
    mutedPatterns,
    input.topic ?? null,
    input.platform ?? null,
    input.language ?? null,
    Math.min(480, Math.max(1, input.limit)),
    input.asOf ?? new Date(),
    input.seed ?? 'feed-v3',
    input.contentIds ?? null,
    input.readerPolicy ?? null,
  ];
  const visSql = feedVisibility(input.visibility, values);
  const followingSql = input.followingUserId
    ? ` AND (EXISTS (SELECT 1 FROM user_source_subscription sub WHERE sub.user_id = $${values.push(input.followingUserId)} AND sub.collection_source_id = cs.id)
        OR EXISTS (SELECT 1 FROM feed_user_preference pref WHERE pref.user_id = $${values.length} AND cs.source_group = ANY(pref.followed_topics)))`
    : "";
  const minutes = "CASE WHEN s.code='web' AND c.platform_details->>'textCompleteness'='full' AND c.body_text IS NOT NULL AND char_length(c.body_text)>0 THEN ceil(char_length(c.body_text)/(CASE WHEN c.language LIKE 'zh%' THEN 400.0 ELSE 1200.0 END))::int END";
  const lens = input.lens==='longread' ? ` AND (${minutes})>=5` : input.lens==='chinese' ? " AND c.language LIKE 'zh%'" :
    input.lens==='visual' ? " AND (cs.reader_type='visual_story' OR EXISTS(SELECT 1 FROM jsonb_array_elements(c.content_media) m WHERE m->>'type' IN ('image','video')))" :
    input.lens==='discussion' ? " AND c.metric_comments>=5" : "";
  const scopeSql = input.channelScope === "info"
    ? " AND s.code = 'web'"
    : input.channelScope === "social"
      ? " AND s.code = ANY(ARRAY['reddit','x','bluesky']::text[])"
      : "";

  const window = `COALESCE(c.created_at_source, c.first_seen_at) >= $12::timestamptz - (GREATEST($3::integer,${input.editorial && !input.contentIds ? 336 : 0}) * interval '1 hour')
    AND COALESCE(c.created_at_source, c.first_seen_at) < $12::timestamptz
    AND c.first_seen_at <= $12::timestamptz
    AND ($14::uuid[] IS NULL OR c.id=ANY($14))`;
  const { rows } = await pool.query(
    `WITH ${feedDiscoveries(window, "$2::text[]")}, visible AS MATERIALIZED (
       SELECT DISTINCT ON (c.id)
         c.id,c.source_id platform_id,c.created_at_source,c.first_seen_at,c.engagement_score,c.velocity_score,
         cs.id collection_source_id,cs.label source_label,cs.tier source_tier,cs.source_group,cs.feed_lane,cs.reader_policy,
         cs.reader_publisher,cs.reader_type,'gaming'=ANY(cs.tags) gaming,
         CASE WHEN cs.reader_policy='updates' AND c.title ~* '(alpha|beta|\\mrc[0-9]|nightly|prerelease)'
           THEN cs.id::text || ':' || to_char(COALESCE(c.created_at_source,c.first_seen_at) AT TIME ZONE 'UTC','YYYY-MM-DD')
           ELSE c.id::text END release_group
       FROM content c
       JOIN source s ON s.id = c.source_id
       JOIN eligible d ON d.content_id = c.id
       JOIN collection_source cs ON cs.id = d.collection_source_id
       WHERE ($15::text IS NULL OR cs.reader_policy=$15 ${input.editorial ? "OR cs.reader_policy='media'" : ''})
         AND NOT (c.id = ANY($4::uuid[]))
         AND NOT (cs.id = ANY($5::uuid[]))
         AND ($6::text[] = '{}' OR c.author_handle IS NULL OR NOT (c.author_handle = ANY($6::text[])))
         AND ($7::text[] = '{}' OR NOT EXISTS (SELECT 1 FROM UNNEST($7::text[]) AS pat WHERE LOWER(COALESCE(c.title, '') || ' ' || COALESCE(c.clean_excerpt, '')) LIKE pat ESCAPE '\\'))
         AND ($8::text IS NULL OR cs.source_group = $8)
         AND ($9::text IS NULL OR s.code = $9)
         AND ($10::text IS NULL OR c.language = $10)${scopeSql}${lens}${followingSql}${visSql}
       ORDER BY c.id, (CASE cs.tier WHEN 'T1' THEN 3 WHEN 'T1_5' THEN 2 ELSE 1 END) DESC, cs.id
     ), releases AS (
       SELECT *,count(*) FILTER (WHERE COALESCE(created_at_source,first_seen_at)>=$12::timestamptz-interval '14 days')
         OVER(PARTITION BY collection_source_id) posts14,row_number() OVER(PARTITION BY release_group ORDER BY COALESCE(created_at_source,first_seen_at) DESC,id) release_rank FROM visible
     ), layered AS (
       SELECT v.*, CASE
         WHEN COALESCE(created_at_source,first_seen_at)>=$12::timestamptz-interval '72 hours' THEN 0
         WHEN COALESCE(created_at_source,first_seen_at)>=$12::timestamptz-interval '7 days' THEN 1
         WHEN COALESCE(created_at_source,first_seen_at)>=$12::timestamptz-interval '30 days' THEN 2 ELSE 3 END AS age_layer
       FROM releases v WHERE release_rank=1 AND COALESCE(created_at_source,first_seen_at)>=$12::timestamptz-($3::integer * interval '1 hour')
     ), shortlist AS (
       SELECT *,row_number() OVER(PARTITION BY age_layer ORDER BY
           ${input.editorial ? "CASE reader_type WHEN 'deep_essay' THEN 30 WHEN 'indie_blog' THEN 28 WHEN 'curated_digest' THEN 27 WHEN 'visual_story' THEN 23 ELSE 14 END / log(2::numeric+GREATEST(0,posts14/14.0-1)) DESC," : ''}md5(id::text || $13::text)) layer_rank,
         row_number() OVER(PARTITION BY source_group ORDER BY age_layer,engagement_score DESC,md5(id::text || $13::text)) domain_rank FROM layered
     ), picked AS (
       SELECT * FROM shortlist ORDER BY ${input.editorial ? "(domain_rank<=8) DESC," : ""}layer_rank,age_layer,id LIMIT $11
     )
     SELECT v.*,${minutes} reading_minutes,s.code platform,c.kind,c.external_id,c.title,c.clean_excerpt,c.url,c.permalink,c.language,
       c.platform_details->>'textCompleteness' completeness,c.content_media,c.author_handle,c.content_author->>'handle' author_fallback,
       c.content_author->>'displayName' author_json_name,c.content_author->>'avatarUrl' author_json_avatar,
       c.community_name,c.platform_details->>'flair' flair,c.card_layout,c.intent_tag,c.hashtags,c.has_media,c.primary_media_url,c.external_domain,
       c.metric_score,c.metric_comments,c.metric_views,c.metric_likes,c.metric_reposts,c.upvote_ratio,c.discussion_ratio,
       ap.display_name AS author_display_name,
       ap.avatar_url AS author_avatar_url,
       COALESCE(ap.verified, FALSE) AS author_verified,
       ap.followers_count AS author_followers_count
     FROM picked v JOIN content c ON c.id=v.id JOIN source s ON s.id=c.source_id
     LEFT JOIN content_author_profile ap ON ap.platform_id = v.platform_id AND ap.author_handle = c.author_handle
     ORDER BY (v.engagement_score + v.velocity_score) DESC, COALESCE(v.created_at_source, v.first_seen_at) DESC, v.id
     LIMIT $11`,
    values,
  );
  const candidates = rows.map(mapCandidateRow);
  const stories = rows.map((row, index) => ({
    id: row.id as string,
    title: row.title ?? row.clean_excerpt ?? "",
    url: row.url as string | null,
    links: Array.isArray(row.content_media)
      ? (row.content_media as FeedCandidateRow["media"]).filter((media) => media.type === "link" && typeof media.url === "string").map((media) => media.url)
      : [],
    publishedAt: (row.created_at_source ?? row.first_seen_at).getTime() as number,
    candidate: candidates[index],
  })).sort((a, b) => a.publishedAt - b.publishedAt || a.id.localeCompare(b.id));
  for (const group of groupStories(stories)) {
    const distinctSources = new Set(group.map(({ candidate }) => candidate.publisher ?? candidate.sourceId)).size;
    for (const { candidate } of group) candidate.corroborationCount = distinctSources;
  }
  return candidates;
}

export async function loadFeedObservationHistory(
  db: Pool,
  actor: Actor,
  contentIds: readonly string[],
  asOf: Date,
  visibility?: BatchMembership,
): Promise<Map<string, number[]>> {
  const histories = new Map<string, number[]>();
  if (!contentIds.length) return histories;
  const values: unknown[] = [contentIds, actor.allowedSourceIds, asOf];
  const visSql = visibility
    ? ` AND ${visibility.contains((v) => `$${values.push(v)}`, "o.content_id")}`
    : "";
  const { rows } = await db.query<{ content_id: string; metrics: Record<string, number | null> }>(
    `SELECT content_id, metrics
     FROM (
       SELECT DISTINCT ON (o.content_id, date_bin('6 hours', observed.at, TIMESTAMPTZ '2000-01-01 UTC'))
         o.content_id, observed.at, o.metrics
       FROM content_observation o
       JOIN collection_source cs ON cs.id=o.collection_source_id
       CROSS JOIN LATERAL (SELECT COALESCE(o.source_observed_at, o.fetched_at) AS at) observed
       WHERE o.content_id = ANY($1::uuid[])
         AND cs.state = 'active' AND cs.feed_lane IN ('discussion', 'release', 'news', 'monitor_only')
         AND ($2::uuid[] IS NULL OR o.collection_source_id = ANY($2))
         AND observed.at BETWEEN $3::timestamptz - interval '48 hours' AND $3
         AND o.fetched_at <= $3
         AND EXISTS (SELECT 1 FROM jsonb_each(o.metrics) m WHERE jsonb_typeof(m.value) = 'number'
           AND m.key IN ('reddit.score', 'reddit.num_comments', 'x.likes', 'x.replies', 'x.reposts', 'bluesky.likes', 'bluesky.replies', 'bluesky.reposts', 'bsky.reposts'))${visSql}
       ORDER BY o.content_id, date_bin('6 hours', observed.at, TIMESTAMPTZ '2000-01-01 UTC'),
         observed.at DESC, o.fetched_at DESC, o.collection_source_id, o.provider, o.evidence_key
     ) snapshots
     ORDER BY content_id, at`,
    values,
  );
  for (const row of rows) {
    let points = histories.get(row.content_id);
    if (!points) histories.set(row.content_id, points = []);
    points.push(scoreObservation(row.metrics).engagementScore);
  }
  return histories;
}

const baselineCaches = new WeakMap<Pool, SwrCache<Map<ContentPlatform, PlatformEngagementBaseline>>>();

function getBaselineCache(pool: Pool): SwrCache<Map<ContentPlatform, PlatformEngagementBaseline>> {
  let cache = baselineCaches.get(pool);
  if (!cache) {
    cache = new SwrCache({ maxEntries: 64, freshMs: 60_000, staleMs: 180_000 });
    baselineCaches.set(pool, cache);
  }
  return cache;
}

export async function loadPlatformEngagementBaselines(
  pool: Pool | PoolClient,
  actor: Actor,
  visibility?: BatchMembership,
): Promise<Map<ContentPlatform, PlatformEngagementBaseline>> {
  const values: unknown[] = [actor.allowedSourceIds];
  const visSql = feedVisibility(visibility, values);
  const recent = feedDiscoveries("COALESCE(c.created_at_source, c.first_seen_at) >= NOW() - interval '7 days'",
    "ARRAY['discussion','release','news']::text[]");
  const runQuery = async () => {
    const { rows } = await pool.query<{
      platform: ContentPlatform;
      p50: number;
      p75: number;
      p90: number;
      max: number;
    }>(
      `WITH ${recent}, visible_recent AS (
         SELECT DISTINCT d.content_id FROM eligible d WHERE TRUE${visSql}
       )
       SELECT
         s.code AS platform,
         COALESCE(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY c.engagement_score), 0)::float8 AS p50,
         COALESCE(PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY c.engagement_score), 0)::float8 AS p75,
         COALESCE(PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY c.engagement_score), 0)::float8 AS p90,
         COALESCE(MAX(c.engagement_score), 1)::float8 AS max
       FROM visible_recent v
       JOIN content c ON c.id=v.content_id
       JOIN source s ON s.id = c.source_id
       GROUP BY s.code`,
      values,
    );
    return new Map(rows.map((row) => [row.platform, row]));
  };
  if ("release" in pool) return runQuery();
  const revision = await readContentRevision(pool);
  const key = JSON.stringify([revision, actor.allowedSourceIds ?? null, visSql, values.slice(1)]);
  return getBaselineCache(pool).get(key, runQuery);
}

export async function loadTopCommentsForPosts(
  pool: Pool | PoolClient,
  actor: Actor,
  posts: ReadonlyArray<{ id: string; platformId: string; kind: string; externalId: string }>,
  maxPerPost = 1,
  visibility?: BatchMembership,
): Promise<Map<string, TopCommentPreview[]>> {
  const result = new Map<string, TopCommentPreview[]>();
  if (!posts.length) return result;
  const payload = posts.map((p) => JSON.stringify(p));
  const values: unknown[] = [payload, maxPerPost, actor.allowedSourceIds];
  const visSql = feedVisibility(visibility, values);
  const { rows } = await pool.query<{
    post_id: string;
    author: string | null;
    body_text: string | null;
    score: number | null;
  }>(
    `WITH targets AS (
       SELECT (v->>'id')::uuid AS post_id, (v->>'platformId')::uuid AS platform_id, v->>'kind' AS kind, v->>'externalId' AS external_id
       FROM UNNEST($1::jsonb[]) AS input(v)
     ),
     matched AS MATERIALIZED (
       SELECT DISTINCT
         t.post_id,
         c.id AS comment_id,
         c.engagement_score,
         c.sort_score
       FROM targets t
       CROSS JOIN LATERAL (
         SELECT c.id, c.source_id, c.engagement_score, COALESCE(c.metric_score, c.metric_likes, 0) AS sort_score
         FROM content c
         WHERE c.content_references @> jsonb_build_array(jsonb_build_object('relation', 'thread_root', 'kind', t.kind, 'externalId', t.external_id))
           AND c.availability = 'available'
           AND c.kind = 'comment'
           AND c.body_text IS NOT NULL
         UNION
         SELECT c.id, c.source_id, c.engagement_score, COALESCE(c.metric_score, c.metric_likes, 0) AS sort_score
         FROM content c
         WHERE c.content_references @> jsonb_build_array(jsonb_build_object('relation', 'reply_to', 'kind', t.kind, 'externalId', t.external_id))
           AND c.availability = 'available'
           AND c.kind = 'comment'
           AND c.body_text IS NOT NULL
       ) c
       WHERE c.source_id = t.platform_id
         AND EXISTS (
           SELECT 1 FROM content_discovery d JOIN collection_source cs ON cs.id = d.collection_source_id
           WHERE d.content_id = c.id AND cs.state = 'active' AND cs.feed_lane IN ('discussion', 'release', 'news')
             AND ($3::uuid[] IS NULL OR cs.id = ANY($3::uuid[]))${visSql}
         )
     ),
     ranked AS (
       SELECT
         m.post_id,
         m.comment_id,
         ROW_NUMBER() OVER (
           PARTITION BY m.post_id
           ORDER BY m.engagement_score DESC, m.sort_score DESC, m.comment_id
         ) AS rn
       FROM matched m JOIN content detail ON detail.id=m.comment_id
       WHERE length(trim(detail.body_text))>=12 AND lower(trim(detail.body_text)) NOT IN ('[removed]','[deleted]')
         AND COALESCE(detail.author_handle,detail.content_author->>'handle','') !~* '(automoderator|bot$)'
     )
     SELECT
       r.post_id,
       COALESCE(c.content_author->>'handle', c.author_handle, 'anon') AS author,
       COALESCE(c.clean_excerpt, left(c.body_text, 200)) AS body_text,
       COALESCE(c.metric_score, c.metric_likes) AS score
     FROM ranked r
     JOIN content c ON c.id = r.comment_id
     WHERE r.rn <= $2
     ORDER BY r.post_id, r.rn`,
    values,
  );
  for (const row of rows) {
    if (!row.body_text) continue;
    const list = result.get(row.post_id) ?? [];
    list.push({ author: row.author ?? "anon", text: row.body_text, score: row.score ?? null });
    result.set(row.post_id, list);
  }
  return result;
}

export async function loadContentDimensionsByIds(
  db: Pool | PoolClient,
  actor: Actor,
  contentIds: readonly string[],
  visibility?: BatchMembership,
): Promise<Map<string, ContentDimensionSummary>> {
  const unique = [...new Set(contentIds)];
  if (!unique.length) return new Map();
  const values: unknown[] = [unique, actor.allowedSourceIds];
  const visSql = visibility
    ? ` AND ${visibility.contains((v) => `$${values.push(v)}`, "d.content_id")}`
    : "";
  const { rows } = await db.query<{
    id: string;
    source_id: string | null;
    platform: ContentPlatform;
    source_group: string | null;
    author_handle: string | null;
    community_name: string | null;
  }>(
    `SELECT DISTINCT ON (c.id)
       c.id,
       cs.id AS source_id,
       s.code AS platform,
       cs.source_group,
       c.author_handle,
       c.community_name
     FROM content c
     JOIN source s ON s.id = c.source_id
     JOIN content_discovery d ON d.content_id = c.id
     JOIN collection_source cs ON cs.id = d.collection_source_id
     WHERE c.id = ANY($1::uuid[])
       AND ($2::uuid[] IS NULL OR cs.id = ANY($2))${visSql}
     ORDER BY c.id, cs.id`,
    values,
  );
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        sourceId: r.source_id,
        platform: r.platform,
        sourceGroup: r.source_group,
        authorHandle: r.author_handle,
        communityName: r.community_name,
      },
    ]),
  );
}
