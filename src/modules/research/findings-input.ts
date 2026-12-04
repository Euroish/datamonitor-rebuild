import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { ContextProjection, DeepResearchDocument, DeepWindowStatistics } from "../../../packages/contracts/src/research-findings";
import { canonical } from "../../shared/canonical";
import { contentVisibility } from "../collection/index";
import { buildScopedSql, type ScopedResearchContext } from "./scope";
import type { ResearchTextDocument } from "./text-sample";

export function findingsFingerprint(documents: DeepResearchDocument[], windows: DeepWindowStatistics): string {
  return createHash("sha256").update(canonical({ documents: [...documents].sort((a, b) => a.id.localeCompare(b.id)), windows })).digest("hex");
}
const time = (ctx: ScopedResearchContext) => ctx.scope.timeBasis === "published_at_or_first_seen"
  ? "COALESCE(c.created_at_source,c.first_seen_at)" : ctx.scope.timeBasis === "collected" ? "c.first_seen_at" : "c.created_at_source";

export async function loadFindingsInput(client: PoolClient, actor: Actor, ctx: ScopedResearchContext, projected: ResearchTextDocument[]) {
  const windowSql = buildScopedSql(actor, ctx, { contentProjection: `c.id,p.code AS platform,${time(ctx)} AS ts,c.engagement_score,
    (c.metric_score IS NOT NULL OR c.metric_likes IS NOT NULL OR c.metric_comments IS NOT NULL) AS measured` });
  const { rows: [windowRow] } = await client.query<{
    from_at: Date | null; to_at: Date | null; split_at: Date | null;
    platforms: Array<{ platform: string; window: "before" | "after"; count: number; avgEngagement: number | null }>;
  }>(`${windowSql.cteSql}, bounds AS (
    SELECT MIN(ts) AS from_at,MAX(ts) AS to_at,MIN(ts)+(MAX(ts)-MIN(ts))/2 AS split_at FROM dedup_content
  ) SELECT *,COALESCE((SELECT jsonb_agg(w ORDER BY w.platform,w.window) FROM (
    SELECT platform,CASE WHEN ts<bounds.split_at THEN 'before' ELSE 'after' END AS window,COUNT(*)::int AS count,
      ROUND(AVG(engagement_score::numeric) FILTER(WHERE measured),6)::float8 AS "avgEngagement"
    FROM dedup_content CROSS JOIN bounds WHERE ts IS NOT NULL GROUP BY 1,2
  ) w),'[]'::jsonb) AS platforms FROM bounds`, windowSql.values);
  const windows: DeepWindowStatistics = { from: windowRow.from_at?.toISOString() ?? null, to: windowRow.to_at?.toISOString() ?? null,
    splitAt: windowRow.split_at?.toISOString() ?? null, platforms: windowRow.platforms };
  if (!projected.length) return { documents: [], windows };
  const { rows } = await client.query<{
    id: string; kind: string; community_name: string | null; created_at_source: Date | null; first_seen_at: Date; url: string | null;
    metric_score: number | null; metric_comments: number | null; metric_likes: number | null; metric_bookmarks: number | null;
    upvote_ratio: number | null; account_created_at: Date | null; parent_id: string | null; post_id: string | null;
  }>(`SELECT c.id,c.kind,c.community_name,c.created_at_source,c.first_seen_at,c.url,
      c.metric_score,c.metric_comments,c.metric_likes,c.metric_bookmarks,c.upvote_ratio,a.account_created_at,
      (SELECT p.id FROM jsonb_array_elements(c.content_references) WITH ORDINALITY AS r(v,n)
       JOIN content p ON p.source_id=c.source_id AND p.kind=r.v->>'kind' AND p.external_id=r.v->>'externalId'
       WHERE r.v->>'relation'='reply_to' ORDER BY r.n LIMIT 1) AS parent_id,
      (SELECT p.id FROM jsonb_array_elements(c.content_references) WITH ORDINALITY AS r(v,n)
       JOIN content p ON p.source_id=c.source_id AND p.kind=r.v->>'kind' AND p.external_id=r.v->>'externalId'
       WHERE r.v->>'relation'='thread_root' ORDER BY r.n LIMIT 1) AS post_id
    FROM content c LEFT JOIN content_author_profile a ON a.platform_id=c.source_id AND a.author_handle=c.author_handle
    WHERE c.id=ANY($1::uuid[]) ORDER BY c.id`, [projected.map(d => d.id)]);
  const contextIds = [...new Set(rows.flatMap(r => [r.parent_id, r.post_id].filter((id): id is string => id !== null)))];
  const context = new Map<string, ContextProjection>();
  const postIds = new Set<string>();
  if (contextIds.length) {
    const contextScope: ScopedResearchContext = { ...ctx,
      dataset: ctx.scope.query ? { ...ctx.dataset, filter: { ...ctx.dataset.filter, query: undefined } } : ctx.dataset,
      scope: { ...ctx.scope, from: null, to: null, kinds: [], languages: [], signal: null, includeUndated: true } };
    const scoped = buildScopedSql(actor, contextScope, { contentIds: contextIds, contentProjection: "c.id" });
    const parents = await client.query<ContextProjection & { kind: string }>(`${scoped.cteSql}
      SELECT c.id AS "contentId",c.kind,p.code AS platform,c.author_handle AS "authorHandle",c.community_name AS community,
        LEFT(c.title,512) AS title,LEFT(c.body_text,800) AS body
      FROM dedup_content d JOIN content c ON c.id=d.id JOIN source p ON p.id=c.source_id`, scoped.values);
    for (const { kind, ...row } of parents.rows) {
      context.set(row.contentId, row);
      if (kind === "post") postIds.add(row.contentId);
    }
  }
  const values: unknown[] = [projected.map(d => d.id), ctx.scope.selectedSourceIds];
  const visibility = contentVisibility(actor).contains(value => { values.push(value); return `$${values.length}`; }, "o.content_id");
  const observations = await client.query<{ content_id: string; provider: string; metric: string; at: Date; value: number }>(
    `WITH points AS (
      SELECT DISTINCT ON(o.content_id,o.provider,m.key,o.source_observed_at)
        o.content_id,o.provider,m.key AS metric,o.source_observed_at AS at,(m.value#>>'{}')::float8 AS value
      FROM content_observation o CROSS JOIN LATERAL jsonb_each(o.metrics) m
      WHERE o.content_id=ANY($1::uuid[]) AND o.collection_source_id=ANY($2::uuid[]) AND (${visibility})
        AND o.source_observed_at IS NOT NULL AND o.time_basis<>'unknown' AND jsonb_typeof(m.value)='number'
        AND m.key IN ('reddit.score','reddit.num_comments','x.likes','x.bookmarks','x.reposts','bluesky.likes','bluesky.reposts')
      ORDER BY o.content_id,o.provider,m.key,o.source_observed_at DESC,o.id DESC
    ), ranked AS (
      SELECT *,ROW_NUMBER() OVER(PARTITION BY content_id,provider,metric ORDER BY at DESC) AS n FROM points
    ) SELECT content_id,provider,metric,at,value FROM ranked WHERE n<=2 ORDER BY content_id,provider,metric,at`, values);
  const byId = new Map(rows.map(r => [r.id, r]));
  const byObservation = new Map<string, DeepResearchDocument["observations"]>();
  for (const row of observations.rows) {
    const group = byObservation.get(row.content_id) ?? [];
    group.push({ provider: row.provider, metric: row.metric, at: row.at.toISOString(), value: Number(row.value) });
    byObservation.set(row.content_id, group);
  }
  const documents: DeepResearchDocument[] = projected.map(doc => {
    const r = byId.get(doc.id)!;
    const parent = r.parent_id ? context.get(r.parent_id) ?? null : null;
    const post = r.post_id ? context.get(r.post_id) ?? null : parent && postIds.has(parent.contentId) ? parent : r.kind === "post"
      ? { contentId: doc.id, platform: doc.platform, authorHandle: doc.author_handle, community: r.community_name, title: doc.title, body: null } : null;
    return { id: doc.id, platform: doc.platform, title: doc.title, body_text: doc.body_text, author_handle: doc.author_handle,
      community: r.community_name, kind: r.kind, publishedAt: r.created_at_source?.toISOString() ?? null,
      firstSeenAt: r.first_seen_at.toISOString(), timestamp: ctx.scope.timeBasis === "collected" ? r.first_seen_at.toISOString()
        : r.created_at_source?.toISOString() ?? (ctx.scope.timeBasis === "published_at_or_first_seen" ? r.first_seen_at.toISOString() : null),
      url: r.url, metrics: { score: r.metric_score, comments: r.metric_comments, likes: r.metric_likes, bookmarks: r.metric_bookmarks, upvoteRatio: r.upvote_ratio },
      accountCreatedAt: r.account_created_at?.toISOString() ?? null,
      context: { post, parent, contextMissing: r.kind === "comment" && (!parent || !post) }, observations: byObservation.get(doc.id) ?? [] };
  });
  if (Buffer.byteLength(JSON.stringify({ documents, windows })) > 24 * 1024 * 1024) throw new Error("Discovery input exceeds its 24 MiB budget; narrow the scope");
  return { documents, windows };
}
