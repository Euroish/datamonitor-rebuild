import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { Filter } from "../../../packages/contracts/src/content";
import {
  compileContentFilter,
  contentSourceTables,
  contentTables,
  matchedAnchors,
  type ContentVisibilityResolver,
} from "./search";

export async function findHydratableRedditPosts(
  db: Pool | PoolClient,
  actor: Actor,
  scope: { sourceIds: string[]; filter: Filter; batchMembership?: import("./search").BatchMembership },
  contentIds: string[],
  availableProviders: string[],
): Promise<Array<{ external_id: string; source_id: string; provider: string }>> {
  if (!contentIds.length || !scope.sourceIds.length || !availableProviders.length) return [];
  const compiled = compileContentFilter(actor, {}, scope.sourceIds, scope.filter, false, scope.batchMembership);
  const match = matchedAnchors(compiled, true);
  compiled.values.push(contentIds, scope.sourceIds, availableProviders);
  const tables = compiled.needsSearchDocument ? contentTables : contentSourceTables;
  return (
    await db.query<{ external_id: string; source_id: string; provider: string }>(
      `${match.cte}
      SELECT c.external_id, target.id AS source_id, target.provider
      FROM ${tables} ${match.joins}
      JOIN LATERAL (
        SELECT cs.id, CASE WHEN cs.primary_provider=ANY($${compiled.values.length}::text[])
          THEN cs.primary_provider ELSE cs.fallback_provider END AS provider
        FROM content_discovery d JOIN collection_source cs ON cs.id=d.collection_source_id
        WHERE d.content_id=c.id AND cs.id=ANY($${compiled.values.length - 1}::uuid[])
          AND (cs.primary_provider=ANY($${compiled.values.length}::text[]) OR cs.fallback_provider=ANY($${compiled.values.length}::text[]))
          AND cs.delivery_mode='pull' AND cs.state='active' AND NOT cs.automatic_collection_blocked
        ORDER BY (cs.primary_provider=ANY($${compiled.values.length}::text[])) DESC, cs.id LIMIT 1
      ) target ON true
      WHERE p.code='reddit' AND c.kind='post' AND c.external_id ~ '^t3_[a-z0-9]{2,32}$'
        AND c.id=ANY($${compiled.values.length - 2}::uuid[])
        ${match.where === "TRUE" ? "" : `AND (${match.where})`}
      ORDER BY target.id,c.id`,
      compiled.values,
    )
  ).rows;
}

export async function findRefreshablePostsForSource(
  db: Pool | PoolClient,
  sourceId: string,
  contentIds: string[],
): Promise<string[]> {
  if (!contentIds.length) return [];
  return (
    await db.query<{ external_id: string }>(
      `SELECT c.external_id FROM content c JOIN content_discovery d ON d.content_id=c.id
       WHERE d.collection_source_id=$1 AND c.id=ANY($2::uuid[]) AND c.kind='post' ORDER BY c.external_id`,
      [sourceId, contentIds],
    )
  ).rows.map(({ external_id }) => external_id);
}

// Each discovery is unique within a source. By default, use its first observation
// (not a later metrics refresh) for acquisition coverage; when basis='published',
// group and filter by source publication date (falling back to first_fetched_at).
export async function sourceDiscoveryDays(
  db: Pool, actor: Actor, sourceIds: string[], from: string, to: string,
  visibility: import("./search").BatchMembership,
  basis: "fetched" | "published" = "fetched",
) {
  const scope = compileContentFilter(actor, {}, sourceIds, {}, false, visibility);
  const start = scope.values.push(from), end = scope.values.push(to);
  const ts = basis === "published" ? "COALESCE(c.created_at_source, d.first_fetched_at)" : "d.first_fetched_at";
  return (await db.query<import("../../../packages/contracts/src/collection").SourceCoverage["daily"][number]>(
    `SELECT d.collection_source_id AS "sourceId",
       (${ts} AT TIME ZONE 'UTC')::date::text AS day,
       count(*) FILTER (WHERE c.kind='post')::int posts,
       count(*) FILTER (WHERE c.kind='comment')::int comments,
       count(*) FILTER (WHERE c.kind='article')::int articles
     FROM content_discovery d JOIN content c ON c.id=d.content_id
     WHERE ${scope.discovery} AND c.availability='available'
       AND ${ts} >= $${start} AND ${ts} < $${end}
     GROUP BY 1,2 ORDER BY 1,2`, scope.values)).rows;
}

export async function countDiscoveriesBySourceSince(
  db: Pool | PoolClient,
  hours: number,
): Promise<Map<string, number>> {
  const rows = (
    await db.query<{ collection_source_id: string; cnt: number }>(
      `SELECT collection_source_id, COUNT(*)::int AS cnt
       FROM content_discovery
       WHERE first_fetched_at >= NOW() - make_interval(hours => $1)
       GROUP BY collection_source_id`,
      [hours],
    )
  ).rows;
  return new Map(rows.map((r) => [r.collection_source_id, Number(r.cnt)]));
}

export async function loadAnnotatedContentByIds(
  db: Pool | PoolClient,
  actor: Actor,
  contentIds: string[],
  resolveContentVisibility?: ContentVisibilityResolver,
): Promise<Map<string, { id: string; title: string | null; body_text: string | null; external_id: string }>> {
  const unique = [...new Set(contentIds)];
  if (!unique.length) return new Map();
  const compiled = compileContentFilter(actor, {}, undefined, {}, false, resolveContentVisibility?.(actor));
  compiled.values.push(unique);
  const rows = (
    await db.query<{ id: string; title: string | null; body_text: string | null; external_id: string }>(
      `SELECT c.id, c.title, c.body_text, c.external_id
       FROM content c JOIN source p ON p.id=c.source_id
       WHERE ${compiled.text} AND c.id=ANY($${compiled.values.length}::uuid[])`,
      compiled.values,
    )
  ).rows;
  return new Map(rows.map((r) => [r.id, r]));
}

export async function isContentVisibleToActor(
  db: Pool | PoolClient,
  actor: Actor,
  contentId: string,
  resolveContentVisibility?: ContentVisibilityResolver,
): Promise<boolean> {
  const compiled = compileContentFilter(actor, {}, undefined, {}, false, resolveContentVisibility?.(actor));
  compiled.values.push(contentId);
  const res = await db.query(
    `SELECT 1 FROM content c JOIN source p ON p.id=c.source_id WHERE ${compiled.text} AND c.id=$${compiled.values.length} LIMIT 1`,
    compiled.values,
  );
  return Boolean(res.rowCount);
}

export async function hasSourceDiscoveries(
  db: Pool | PoolClient,
  sourceId: string,
): Promise<boolean> {
  const { rowCount } = await db.query(
    "SELECT 1 FROM content_discovery WHERE collection_source_id=$1 LIMIT 1",
    [sourceId],
  );
  return Boolean(rowCount);
}


export async function isWebArticlePullSource(db: Pool | PoolClient, id: string) {
  const { rowCount } = await db.query(
    "SELECT cs.id FROM collection_source cs JOIN source s ON s.id=cs.platform_id WHERE cs.id=$1 " +
      "AND s.code='web' AND cs.delivery_mode='pull' AND cs.content_kind='article'",
    [id],
  );
  return Boolean(rowCount);
}

export async function findCommunityHydrationCandidates(
  db: PoolClient, sourceId: string, community: string, visibility: import("./search").BatchMembership,
  commentLimit = 15,
): Promise<string[]> {
  const values: unknown[] = [sourceId, community, commentLimit];
  const visible = visibility.contains((value) => `$${values.push(value)}`, "d.content_id");
  const { rows } = await db.query<{ external_id: string }>(
    `WITH recent_posts AS (
       SELECT c.external_id, c.metric_comments, c.engagement_score
       FROM content_discovery d
       JOIN content c ON c.id=d.content_id
       WHERE d.collection_source_id=$1 AND c.community_name=$2
         AND c.kind='post' AND c.availability='available'
         AND c.external_id ~ '^t3_[a-z0-9]{2,32}$'
         AND COALESCE(c.created_at_source,c.first_seen_at) >= now()-interval '7 days'
         AND c.metric_comments IS NOT NULL AND ${visible}
     ), hot_posts AS MATERIALIZED (
       -- A strict > P80 drops every thread in small communities or tied maxima.
       SELECT * FROM recent_posts WHERE metric_comments > 0
       ORDER BY metric_comments DESC, engagement_score DESC NULLS LAST, external_id
       LIMIT (SELECT (count(*) + 4) / 5 FROM recent_posts)
     )
     SELECT p.external_id FROM hot_posts p
     CROSS JOIN LATERAL (
       SELECT count(*) AS sampled FROM (
         SELECT 1 FROM content r JOIN content_discovery d ON d.content_id=r.id
         WHERE d.collection_source_id=$1 AND r.community_name=$2 AND r.kind='comment'
           AND r.availability='available' AND r.has_text AND ${visible}
           AND r.content_references @> jsonb_build_array(jsonb_build_object(
             'relation','thread_root','kind','post','externalId',p.external_id))
         LIMIT $3
       ) replies
     ) coverage
     WHERE sampled < least(p.metric_comments,$3::int)
     ORDER BY sampled, p.metric_comments DESC, p.engagement_score DESC, p.external_id`,
    values,
  );
  return rows.map(({ external_id }) => external_id);
}

export async function countSourceSamples(db: Pool, id: string, from: string, to: string, membership?: import("./search").BatchMembership) {
  const values: unknown[] = [id, from, to];
  const restricted = membership?.contains(value => "$" + values.push(value), "d.content_id");
  const { rows: [row] } = await db.query<{ count: string }>(
    "SELECT COUNT(DISTINCT d.content_id)::text AS count FROM content_discovery d JOIN content c ON c.id=d.content_id " +
      "WHERE d.collection_source_id=$1 AND c.created_at_source >= $2 AND c.created_at_source < $3" +
      (restricted ? " AND " + restricted : ""), values,
  );
  return Number(row?.count ?? 0);
}

export async function listScopedContentIds(
  db: Pool | PoolClient,
  actor: Actor,
  scope: { sourceIds: string[]; filter: Filter; batchMembership?: import("./search").BatchMembership },
  visibility?: import("./search").BatchMembership,
  maxItems = 50000,
): Promise<Array<{ id: string; sourceId: string }>> {
  const compiled = compileContentFilter(actor, {}, scope.sourceIds, scope.filter, false, scope.batchMembership);
  const vis = visibility?.contains(v => "$" + compiled.values.push(v), "c.id");
  const tables = compiled.needsSearchDocument ? contentTables : contentSourceTables;
  compiled.values.push(maxItems);
  const limitParam = `$${compiled.values.length}`;
  const { rows } = await db.query<{ id: string; source_id: string }>(
    `SELECT DISTINCT ON (c.id) c.id, d.collection_source_id AS source_id
     FROM ${tables}
     JOIN content_discovery d ON d.content_id = c.id AND d.collection_source_id = ANY($1::uuid[])
     WHERE ${compiled.text}${vis ? ` AND ${vis}` : ""}
     ORDER BY c.id, d.first_fetched_at ASC
     LIMIT ${limitParam}`,
    [scope.sourceIds.length ? compiled.values[0] : [], ...compiled.values.slice(1)],
  );
  return rows.map((r) => ({ id: r.id, sourceId: r.source_id }));
}
