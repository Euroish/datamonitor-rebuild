import { createHash } from "node:crypto";
import type { Pool } from "pg";
import type { OpenTopicQueryValue } from "../../../packages/contracts/src/open-topics";
import type { ContentPlatform } from "../../../packages/contracts/src/common";
import { normalizePublicSearchText } from "../content/index";
import { fail } from "../../shared/errors";
import { stripHtmlToPlainText } from "../../shared/text/html";

import { BASELINE30 } from "../../shared/analytics-scope";

const DAY = 86_400_000;

type CommunityOptions = { timeBasis?: 'published' | 'published_at_or_first_seen'; version?: string; day?: string; offset?: number };
type Window = { from: string; to: string };
type Filters = { query: string | null; community: string | null };
type PageItem = { id: string; title: string | null; excerpt: string | null; url: string | null;
  platform: ContentPlatform; community: string | null; eventAt: string; cursorTime: string };
type Row = {
  directory: { subreddit: string; count: number; latest: string | null; representative: {id:string;title:string}|null; trend:{day:string;postCount:number}[] }[] | null;
  version: string; fallback_count: number;
  slug: string; question: string; monitor_paused: boolean; as_of: Date;
  sample_size: number; authorized_sources: number; active_sources: number; blocked_sources: number;
  last_success_at: Date | null; last_evidence_at: Date | null; buckets: { day: string; count: number }[];
  communities: { community: string | null; count: number }[]; evidence: PageItem[];
};

function resolveWindow(query: OpenTopicQueryValue): Window {
  if (Boolean(query.from) !== Boolean(query.to)) fail(422, "from and to must be supplied together");
  const end = query.to ? Date.parse(query.to) : Date.now();
  const start = query.from ? Date.parse(query.from) : end - 7 * DAY;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end || end - start > 90 * DAY) {
    fail(422, "Expected from before to and a window no longer than 90 days");
  }
  return { from: new Date(start).toISOString(), to: new Date(end).toISOString() };
}

function resolveFilters(query: OpenTopicQueryValue): Filters {
  const term = query.query === undefined ? null : normalizePublicSearchText(query.query);
  if (term !== null && (!term || /[\u0000-\u001f]/u.test(term))) fail(422, "Invalid title search");
  const community = query.community === undefined ? null : query.community.trim().replace(/^r\//i, "").toLowerCase();
  if (community !== null && !community) fail(422, "Invalid community");
  return { query: term, community };
}

function signature(slug: string, window: Window, filters: Filters) {
  return createHash("sha256").update(JSON.stringify([slug, window, filters])).digest("hex");
}

function readCursor(raw: string, expected: string) {
  try {
    const cursor = JSON.parse(Buffer.from(raw, "base64url").toString()) as Record<string, unknown>;
    if (typeof cursor.signature !== "string" || typeof cursor.id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor.id) ||
      typeof cursor.time !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(cursor.time) ||
      !Number.isFinite(Date.parse(cursor.time)) || new Date(cursor.time).toISOString() !== `${cursor.time.slice(0, 23)}Z`) {
      throw new Error("Invalid cursor");
    }
    if (cursor.signature !== expected) fail(409, "cursor_scope_changed");
    return { id: cursor.id, time: cursor.time };
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 409) throw error;
    return fail(422, "Invalid cursor");
  }
}

// One statement supplies both the aggregate and evidence page from one MVCC
// snapshot. Every discovery and observed provider must be authorized:
// canonical fields can be filled by another source, provider or private batch.
async function queryTopics(pool: Pool, options: {
  communityOptions?: CommunityOptions;
  slug: string | null; after: string | null; topicLimit: number; window: Window; filters: Filters;
  cursor: { id: string; time: string } | null; pageSize: number; details: boolean; communityView?: boolean;
}): Promise<Row[]> {
  const { rows } = await pool.query<Row>(`
    WITH input AS (
      SELECT $1::text slug, $2::timestamptz from_at, $3::timestamptz to_at, $4::text term,
        $5::text community, $6::timestamptz cursor_at, $7::uuid cursor_id,
        $8::int page_size, $9::text after_slug, $10::int topic_limit, $11::boolean details
    ), published AS MATERIALIZED (
      SELECT CASE WHEN $12::boolean THEN 'communities' ELSE t.slug END slug,t.slug policy_slug,t.question,t.monitor_id,m.enabled FROM intel_open_topic t
      JOIN intel_monitor m ON m.id=t.monitor_id CROSS JOIN input i
      WHERE t.published AND (i.slug IS NULL OR t.slug=i.slug)
        AND (i.slug IS NOT NULL OR i.after_slug IS NULL OR t.slug>i.after_slug)
      ORDER BY t.slug LIMIT (SELECT topic_limit FROM input)
    ), topics AS MATERIALIZED (
      SELECT * FROM published
      UNION ALL SELECT 'communities',NULL,NULL,NULL,true WHERE $12
    ), sources AS MATERIALIZED (
      SELECT t.slug,os.collection_source_id,os.allowed_providers,os.allow_title,os.allow_excerpt,os.allow_url,os.allow_community,
        cs.state,cs.automatic_collection_blocked,cs.last_success_at
      FROM topics t JOIN intel_open_topic_source os ON os.topic_slug=t.policy_slug AND os.enabled AND cardinality(os.allowed_providers)>0
      JOIN intel_monitor_source ms ON ms.monitor_id=t.monitor_id AND ms.collection_source_id=os.collection_source_id
      JOIN collection_source cs ON cs.id=os.collection_source_id AND cs.feed_lane='monitor_only'
      UNION ALL
      SELECT 'communities',cs.id,ARRAY[cs.primary_provider]::text[],true,true,true,true,
        cs.state,cs.automatic_collection_blocked,cs.last_success_at
      FROM collection_source cs JOIN source platform ON platform.id=cs.platform_id
      WHERE $12 AND platform.code='reddit' AND cs.target->>'type'='community'
        AND lower(cs.target->>'community')=ANY($16::text[])
        AND cs.feed_lane<>'monitor_only' AND NOT cs.monitor_managed AND NOT cs.user_managed
        AND NOT EXISTS (SELECT 1 FROM intel_open_topic_source os WHERE os.collection_source_id=cs.id)
        AND NOT EXISTS (SELECT 1 FROM intel_monitor_source ms WHERE ms.collection_source_id=cs.id)
    ), eligible AS MATERIALIZED (
      SELECT s.slug,c.id,p.code platform,c.title,c.clean_excerpt,c.permalink,c.url,c.community_name,
        c.created_at_source IS NULL fallback, COALESCE(c.created_at_source,MIN(d.first_fetched_at)) event_at,MAX(d.last_fetched_at) evidence_at,
        BOOL_AND(s.allow_title) allow_title,BOOL_AND(s.allow_excerpt) allow_excerpt,
        BOOL_AND(s.allow_url) allow_url,BOOL_AND(s.allow_community) allow_community
      FROM sources s JOIN content_discovery d ON d.collection_source_id=s.collection_source_id
      JOIN content c ON c.id=d.content_id JOIN source p ON p.id=c.source_id CROSS JOIN input i
      WHERE c.kind='post' AND c.availability='available'
        AND (NOT $12::boolean OR (p.code='reddit' AND EXISTS (
          SELECT 1 FROM content_discovery direct JOIN collection_source cs ON cs.id=direct.collection_source_id
          JOIN sources permitted ON permitted.collection_source_id=cs.id AND permitted.slug=s.slug
          WHERE direct.content_id=c.id AND cs.target->>'type'='community'
            AND lower(cs.target->>'community')=lower(c.community_name))))
        AND ((NOT $13::boolean AND c.created_at_source IS NULL) OR (c.created_at_source>=i.from_at AND c.created_at_source<i.to_at))
        AND NOT EXISTS (
          SELECT 1 FROM content_discovery other
          WHERE other.content_id=c.id AND NOT EXISTS (
            SELECT 1 FROM sources allowed WHERE allowed.slug=s.slug AND allowed.collection_source_id=other.collection_source_id
          )
        )
        AND NOT EXISTS (
          SELECT 1 FROM content_discovery pd WHERE pd.content_id=c.id AND NOT EXISTS (
            SELECT 1 FROM content_observation po WHERE po.content_id=pd.content_id
              AND po.collection_source_id=pd.collection_source_id
          )
        )
        AND NOT EXISTS (
          SELECT 1 FROM content_observation o WHERE o.content_id=c.id AND NOT EXISTS (
            SELECT 1 FROM sources allowed WHERE allowed.slug=s.slug AND allowed.collection_source_id=o.collection_source_id
              AND o.provider=ANY(allowed.allowed_providers)
          )
        )
        AND NOT EXISTS (
          SELECT 1 FROM collection_batch_item bi JOIN collection_batch b ON b.id=bi.batch_id
          WHERE bi.content_id=c.id AND b.visibility='private'
        )
        AND NOT EXISTS (
          SELECT 1 FROM content_discovery bd WHERE bd.content_id=c.id
            AND EXISTS (SELECT 1 FROM collection_batch_item bi JOIN collection_batch b ON b.id=bi.batch_id
              WHERE bi.content_id=c.id AND b.collection_source_id=bd.collection_source_id)
            AND NOT EXISTS (SELECT 1 FROM collection_batch_item bi JOIN collection_batch b ON b.id=bi.batch_id
              WHERE bi.content_id=c.id AND b.collection_source_id=bd.collection_source_id
                AND b.visibility='shared' AND b.discarded_at IS NULL)
        )
      GROUP BY s.slug,c.id,p.code
    ), filtered AS MATERIALIZED (
      SELECT e.*, CASE WHEN e.allow_community THEN left(e.community_name,120) END public_community,
        CASE WHEN e.allow_title AND char_length(e.title)<=500 AND doc.title_length<=500 THEN e.title END public_title
      FROM eligible e CROSS JOIN input i
      LEFT JOIN public_content_search_document doc ON doc.content_id=e.id
      WHERE e.event_at>=i.from_at AND e.event_at<i.to_at AND (NOT $12::boolean OR e.allow_community)
        AND (i.term IS NULL OR (e.allow_title AND char_length(e.title)<=500 AND doc.title_length<=500
          AND e.title !~ '[<&]'
          AND position(i.term in btrim(regexp_replace(lower(normalize(e.title,NFKC)),'[[:space:]]+',' ','g')))>0
          AND position(i.term in substring(doc.search_text from 1 for doc.title_length))>0))
        AND (i.community IS NULL OR (e.allow_community AND CASE WHEN $12 THEN lower(e.community_name) ELSE left(e.community_name,120) END=i.community))
    )
    SELECT DISTINCT ON (t.slug) t.slug,t.question,NOT t.enabled monitor_paused,NOW() as_of,
      CASE WHEN $12 AND i.community IS NULL THEN (
        WITH daily AS (
          SELECT lower(public_community) subreddit,(event_at AT TIME ZONE 'UTC')::date AS day,
            count(*) n,max(event_at) FILTER(WHERE NOT fallback) latest,
            (array_agg(jsonb_build_object('id',id,'title',public_title) ORDER BY event_at DESC,id DESC)
              FILTER(WHERE public_title IS NOT NULL))[1] representative
          FROM filtered GROUP BY 1,2
        )
        SELECT jsonb_agg(d) FROM (
          SELECT subreddit,sum(n) count,max(latest) latest,
            (array_agg(representative ORDER BY day DESC) FILTER(WHERE representative IS NOT NULL))[1] representative,
            jsonb_agg(jsonb_build_object('day',day,'postCount',n) ORDER BY day) trend
          FROM daily GROUP BY subreddit
        ) d
      ) END directory,
      (SELECT count(*)::int FROM filtered f WHERE f.slug=t.slug) sample_size,
      CASE WHEN $12 THEN (SELECT count(*)::int FROM filtered f WHERE f.slug=t.slug AND fallback) END fallback_count,
      CASE WHEN $12 AND i.community IS NOT NULL THEN (SELECT md5(jsonb_build_array(i.community,i.from_at,i.to_at,$13,string_agg(md5(jsonb_build_array(
        f.id,f.event_at,f.fallback,f.public_title,CASE WHEN allow_excerpt THEN clean_excerpt END,
        CASE WHEN allow_url THEN COALESCE(permalink,url) END)::text),'' ORDER BY f.id))::text)
        FROM filtered f WHERE f.slug=t.slug) END version,
      (SELECT count(*)::int FROM sources s WHERE s.slug=t.slug) authorized_sources,
      (SELECT count(*)::int FROM sources s WHERE s.slug=t.slug AND s.state='active') active_sources,
      (SELECT count(*)::int FROM sources s WHERE s.slug=t.slug AND s.automatic_collection_blocked) blocked_sources,
      (SELECT max(s.last_success_at) FROM sources s WHERE s.slug=t.slug) last_success_at,
      (SELECT max(f.evidence_at) FROM filtered f WHERE f.slug=t.slug) last_evidence_at,
      CASE WHEN i.details THEN COALESCE((SELECT jsonb_agg(to_jsonb(b) ORDER BY b.day) FROM (
        SELECT (f.event_at AT TIME ZONE 'UTC')::date::text AS "day",count(*)::int AS "count"
        FROM filtered f WHERE f.slug=t.slug GROUP BY 1
      ) b),'[]'::jsonb) ELSE '[]'::jsonb END buckets,
      CASE WHEN i.details THEN COALESCE((SELECT jsonb_agg(to_jsonb(g) ORDER BY g.count DESC,g.community NULLS LAST) FROM (
        SELECT f.public_community AS community,count(*)::int AS "count" FROM filtered f WHERE f.slug=t.slug
        GROUP BY 1 ORDER BY "count" DESC,community NULLS LAST LIMIT 101
      ) g),'[]'::jsonb) ELSE '[]'::jsonb END communities,
      CASE WHEN i.details THEN COALESCE((SELECT jsonb_agg(to_jsonb(page) ORDER BY page."eventAt" DESC,page.id DESC) FROM (
        SELECT f.id,f.public_title title,
          CASE WHEN f.allow_excerpt THEN f.clean_excerpt END excerpt,
          CASE WHEN f.allow_url THEN COALESCE(f.permalink,f.url) END url,
          f.platform,f.public_community community,f.event_at AS "eventAt",
          to_char(f.event_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorTime"
        FROM filtered f WHERE f.slug=t.slug
          AND ($14::date IS NULL OR (f.event_at AT TIME ZONE 'UTC')::date=$14)
          AND (i.cursor_at IS NULL OR (f.event_at,f.id)<(i.cursor_at,i.cursor_id))
        ORDER BY f.event_at DESC,f.id DESC LIMIT (i.page_size+1) OFFSET $15
      ) page),'[]'::jsonb) ELSE '[]'::jsonb END evidence
    FROM topics t CROSS JOIN input i ORDER BY t.slug`, [
    options.slug, options.window.from, options.window.to, options.filters.query, options.filters.community,
    options.cursor?.time ?? null, options.cursor?.id ?? null, options.pageSize,
    options.after, options.topicLimit, options.details, options.communityView ?? false,
    options.communityOptions?.timeBasis==='published',options.communityOptions?.day ?? null,options.communityOptions?.offset ?? 0, BASELINE30,
  ]);
  return rows;
}

function summary(row: Row, window: Window) {
  return {
    slug: row.slug, question: row.question, sampleSize: row.sample_size,
    window: { ...window, bucket: "utc_day" as const, timeBasis: "published_at_or_first_seen" as const },
    coverage: { model: "stored_sample" as const, completeness: "unknown" as const,
      authorizedSources: row.authorized_sources, activeSources: row.active_sources, blockedSources: row.blocked_sources,
      monitorPaused: row.monitor_paused, lastSuccessAt: row.last_success_at?.toISOString() ?? null,
      lastEvidenceAt: row.last_evidence_at?.toISOString() ?? null, asOf: row.as_of.toISOString() },
  };
}

function safeText(value: string | null, limit: number) {
  return value === null ? null : Array.from(stripHtmlToPlainText(value).trim()).slice(0, limit).join("") || null;
}

function safeUrl(value: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export async function readOpenCommunities(pool: Pool, input: CommunityOptions & { community?: string; search?: string; after?: string; limit?: number; days?: number; range?: Window }) {
  const to = new Date().toISOString();
  const window = input.range ?? { from: input.community ? new Date(Date.parse(to)-(input.days ?? 30)*DAY).toISOString() : '1970-01-01T00:00:00.000Z', to };
  const [row] = await queryTopics(pool, { slug: null, after: null, topicLimit: 1000, window,
    filters: { query: null, community: input.community ?? null }, cursor: null, pageSize: 30, details: Boolean(input.community), communityView: true,
    communityOptions: {...input,timeBasis:input.timeBasis ?? (input.range && !input.community ? 'published' : 'published_at_or_first_seen')} });
  if (input.community) {
    if (input.version && (row?.version!==input.version || !row.sample_size)) fail(409,'Published sample changed; refresh the report');
    if (!row || (!row.sample_size && !BASELINE30.includes(input.community))) fail(404, 'Published community sample not found');
    return { subreddit: input.community, window: {...window,timeBasis:input.timeBasis ?? 'published_at_or_first_seen'}, public: true,
      version:row.version, fallbackCount:row.fallback_count, nextOffset:row.evidence.length>30 ? (input.offset ?? 0)+30 : null, buckets: row.buckets,
      evidence: row.evidence.slice(0,30).map(item => ({ id: item.id, title: safeText(item.title,500), excerpt: safeText(item.excerpt,220), url: safeUrl(item.url), community: item.community, eventAt: item.eventAt })) };
  }
  return publicCommunityDirectory(row?.directory ?? null,input);
}

export function publicCommunityDirectory(directory: Row["directory"], input: {search?:string; after?:string; limit?:number; range?:Window}) {
  const samples = new Map(directory?.map(item => [item.subreddit,item]));
  const names = [...new Set([...BASELINE30,...samples.keys()])]
    .filter(name => name > (input.after ?? '') && name.includes((input.search ?? '').toLowerCase())).sort();
  const selected = names.slice(0,input.limit ?? 100);
  return { ...(input.range ? {window:input.range} : {}), items: selected.map(subreddit => {
    const sample = samples.get(subreddit);
    const post = sample?.representative;
    const title = post && safeText(post.title,500);
    const postCount = sample?.count ?? 0;
    return { subreddit, collectionState: sample ? 'published' : 'historical', ...(input.range ? {summary:{
      postCount, commentCount:0, totalCount:postCount, latestPostPublishedAt:sample?.latest ?? null,
      latestCommentPublishedAt:null, representativePost:post && title ? {id:post.id,title} : null,
      trend:sample?.trend ?? [],
    }} : {}) };
  }), nextCursor: names.length > selected.length ? selected.at(-1) : null };
}

export async function listOpenTopics(pool: Pool, query: { after?: string; limit?: number }) {
  const limit = query.limit ?? 20;
  const window = resolveWindow({});
  const rows = await queryTopics(pool, { slug: null, after: query.after ?? null, topicLimit: limit + 1,
    window, filters: { query: null, community: null }, cursor: null, pageSize: 1, details: false });
  const page = rows.slice(0, limit);
  return { topics: page.map(row => summary(row, window)), nextAfter: rows.length > limit ? page.at(-1)!.slug : null };
}

export async function readOpenTopic(pool: Pool, slug: string, query: OpenTopicQueryValue) {
  if (query.cursor && (!query.from || !query.to)) fail(422, "Pagination requires the returned absolute window");
  const window = resolveWindow(query);
  const filters = resolveFilters(query);
  const hash = signature(slug, window, filters);
  const cursor = query.cursor ? readCursor(query.cursor, hash) : null;
  const limit = query.limit ?? 20;
  const [row] = await queryTopics(pool, { slug, after: null, topicLimit: 1, window, filters, cursor, pageSize: limit, details: true });
  if (!row) fail(404, "Topic not found");
  const page = row.evidence.slice(0, limit);
  const last = page.at(-1);
  return {
    topic: summary(row, window), filters, buckets: row.buckets,
    communities: row.communities.slice(0, 100), communitiesTruncated: row.communities.length > 100,
    evidence: page.map(item => ({ id: item.id, title: safeText(item.title, 500), excerpt: safeText(item.excerpt, 220),
      url: safeUrl(item.url), platform: item.platform, community: item.community, eventAt: item.eventAt })),
    nextCursor: row.evidence.length > limit && last
      ? Buffer.from(JSON.stringify({ signature: hash, id: last.id, time: last.cursorTime })).toString("base64url") : null,
  };
}
