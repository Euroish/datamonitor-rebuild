import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { ContentPlatform } from "../../../packages/contracts/src/common";
import { getUserRoleStatus } from "../access/index";
import { contentVisibility } from "../collection/index";
import { readContentRevision } from "../content/index";
import { watchlistCounts } from "./watchlist";
import { queryScopedBucketStats, type RawBucketStats } from "./queries";
import { extractCooccurringTerms } from "./metrics";

interface UpsertBucketRow {
  bucketAt: string;
  bucketSize: "6h" | "1d";
  scopeKind: "monitor" | "keyword" | "author" | "subreddit";
  scopeId: string;
  platform: string;
  stats: RawBucketStats;
  topTerms: Array<{ term: string; count: number }>;
}

async function upsertRollupBuckets(db: Pool | PoolClient, rows: readonly UpsertBucketRow[]) {
  if (!rows.length) return;
  const payload = rows.map((r) =>
    JSON.stringify({
      bucketAt: r.bucketAt,
      bucketSize: r.bucketSize,
      scopeKind: r.scopeKind,
      scopeId: r.scopeId,
      platform: r.platform,
      postCount: r.stats.postCount,
      commentCount: r.stats.commentCount,
      uniqueAuthors: r.stats.uniqueAuthors,
      sumScore: r.stats.sumScore,
      sumComments: r.stats.sumComments,
      sumViews: r.stats.sumViews,
      sumLikes: r.stats.sumLikes,
      sumReposts: r.stats.sumReposts,
      sumBookmarks: r.stats.sumBookmarks,
      avgEngagementRate: r.stats.avgEngagementRate,
      scoreSampleSize: r.stats.scoreSampleSize,
      commentsSampleSize: r.stats.commentsSampleSize,
      viewsSampleSize: r.stats.viewsSampleSize,
      likesSampleSize: r.stats.likesSampleSize,
      engagementSampleSize: r.stats.engagementSampleSize,
      engagementRateSampleSize: r.stats.engagementRateSampleSize,
      p90Engagement: r.stats.p90Engagement,
      intentCounts: r.stats.intentCounts,
      topDomains: r.stats.topDomains,
      topTerms: r.topTerms,
      summaryJson: {
        medianScore: r.stats.medianScore ?? null,
        p90Score: r.stats.p90Score ?? null,
        excludedTop1Score: r.stats.excludedTop1Score ?? null,
        repostCount: r.stats.repostCount ?? 0,
      },
      eligibleDocumentCount: (r.topTerms[0] as { eligibleDocumentCount?: number } | undefined)?.eligibleDocumentCount ?? 0,
    }),
  );
  await db.query(
    `INSERT INTO intel_rollup_bucket(
       bucket_at, bucket_size, scope_kind, scope_id, platform,
       post_count, comment_count, unique_authors,
       sum_score, sum_comments, sum_views, sum_likes, sum_reposts, sum_bookmarks,
       avg_engagement_rate, p90_engagement, intent_counts, top_domains, top_terms, summary_json,
       score_sample_size, comments_sample_size, views_sample_size, likes_sample_size, engagement_sample_size,
       engagement_rate_sample_size, eligible_document_count, method_version, updated_at
     )
     SELECT
       (v->>'bucketAt')::timestamptz, v->>'bucketSize', v->>'scopeKind', v->>'scopeId', v->>'platform',
       (v->>'postCount')::int, (v->>'commentCount')::int, (v->>'uniqueAuthors')::int,
       (v->>'sumScore')::bigint, (v->>'sumComments')::bigint, (v->>'sumViews')::bigint,
       (v->>'sumLikes')::bigint, (v->>'sumReposts')::bigint, (v->>'sumBookmarks')::bigint,
       (v->>'avgEngagementRate')::float8, (v->>'p90Engagement')::real,
       v->'intentCounts', v->'topDomains', v->'topTerms', v->'summaryJson',
       (v->>'scoreSampleSize')::int, (v->>'commentsSampleSize')::int, (v->>'viewsSampleSize')::int,
       (v->>'likesSampleSize')::int, (v->>'engagementSampleSize')::int, (v->>'engagementRateSampleSize')::int, (v->>'eligibleDocumentCount')::int, 'shared-df-v3', NOW()
     FROM UNNEST($1::jsonb[]) AS input(v)
     ON CONFLICT (bucket_at, bucket_size, scope_kind, scope_id, platform) DO UPDATE SET
       post_count = EXCLUDED.post_count,
       comment_count = EXCLUDED.comment_count,
       unique_authors = EXCLUDED.unique_authors,
       sum_score = EXCLUDED.sum_score,
       sum_comments = EXCLUDED.sum_comments,
       sum_views = EXCLUDED.sum_views,
       sum_likes = EXCLUDED.sum_likes,
       sum_reposts = EXCLUDED.sum_reposts,
       sum_bookmarks = EXCLUDED.sum_bookmarks,
       avg_engagement_rate = EXCLUDED.avg_engagement_rate,
       score_sample_size = EXCLUDED.score_sample_size,
       comments_sample_size = EXCLUDED.comments_sample_size,
       views_sample_size = EXCLUDED.views_sample_size,
       likes_sample_size = EXCLUDED.likes_sample_size,
       engagement_sample_size = EXCLUDED.engagement_sample_size,
       engagement_rate_sample_size = EXCLUDED.engagement_rate_sample_size,
       p90_engagement = EXCLUDED.p90_engagement,
       intent_counts = EXCLUDED.intent_counts,
       top_domains = EXCLUDED.top_domains,
       top_terms = EXCLUDED.top_terms,
       summary_json = EXCLUDED.summary_json,
       eligible_document_count = EXCLUDED.eligible_document_count, method_version = EXCLUDED.method_version,
       updated_at = NOW()`,
    [payload],
  );
}

const rollupInputSql = `jsonb_build_object(
  'revision', m.revision,
  'sources', COALESCE((SELECT jsonb_agg(jsonb_build_array(cs.id, cs.evidence_revision::text) ORDER BY cs.id)
    FROM intel_monitor_source ms JOIN collection_source cs ON cs.id=ms.collection_source_id
    WHERE ms.monitor_id=m.id), '[]'::jsonb))`;

async function readRollupInput(client: PoolClient, monitorId: string) {
  const { rows: [row] } = await client.query<{ owner_user_id: string; input: object }>(
    `SELECT m.owner_user_id, ${rollupInputSql} AS input FROM intel_monitor m WHERE m.id=$1`,
    [monitorId],
  );
  return row;
}

export async function refreshMonitorRollups(pool: Pool, monitorId: string, lookbackDays = 30): Promise<number> {
  const client = await pool.connect();
  let locked = false;
  let inTransaction = false;
  try {
    // Take the advisory lock before the snapshot so competing refreshes cannot
    // publish their snapshots out of order. It does not lock collection rows.
    await client.query("SELECT pg_advisory_lock(hashtextextended('intel-rollup:' || $1, 0))", [monitorId]);
    locked = true;
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    inTransaction = true;
    const { rows: [clock] } = await client.query<{ as_of: Date }>("SELECT statement_timestamp() AS as_of");
    const input = await readRollupInput(client, monitorId);
    if (!input) {
      await client.query("COMMIT");
      inTransaction = false;
      return 0;
    }
    const owner = await getUserRoleStatus(client, input.owner_user_id);
    const ownerRole: "owner" | "admin" | "viewer" =
      owner?.role === "owner" || owner?.role === "admin" ? owner.role : "viewer";
    const visibility = contentVisibility({ role: ownerRole, userId: input.owner_user_id });
    const { rows: sourceRows } = await client.query<{ collection_source_id: string }>(
      "SELECT collection_source_id FROM intel_monitor_source WHERE monitor_id=$1", [monitorId],
    );
    const { rows: targets } = await client.query<{ target_value: string }>(
      "SELECT DISTINCT target_value FROM intel_monitor_target WHERE monitor_id=$1", [monitorId],
    );
    const sourceIds = sourceRows.map((row) => row.collection_source_id);
    const to = clock.as_of;
    const from = new Date(to.getTime() - lookbackDays * 86_400_000);
    from.setUTCHours(0, 0, 0, 0);
    const h6From = new Date(to.getTime() - Math.min(lookbackDays, 14) * 86_400_000);
    h6From.setUTCHours(0, 0, 0, 0);
    const dailyBuckets = await queryScopedBucketStats(client, { sourceIds, from, to, bucketSize: "1d", visibility });
    const h6Buckets = await queryScopedBucketStats(client, { sourceIds, from: h6From, to, bucketSize: "6h", visibility });
    // Daily buckets end at the snapshot. Include future-dated posts separately
    // for the watchlist, without changing the analytics bucket contract.
    let watch;
    if (lookbackDays >= 13) {
      const params: unknown[] = [sourceIds, to];
      const allowed = visibility.contains(value => `$${params.push(value)}`, "d.content_id");
      const { rows: [tail] } = await client.query<{ today: number; total: number }>(
        `SELECT count(*)::int total,
           count(*) FILTER (WHERE (COALESCE(c.created_at_source,c.first_seen_at) AT TIME ZONE 'UTC')::date
             = ($2::timestamptz AT TIME ZONE 'UTC')::date)::int today
         FROM content c WHERE c.kind <> 'comment' AND c.availability='available'
           AND COALESCE(c.created_at_source,c.first_seen_at)>=$2
           AND EXISTS (SELECT 1 FROM content_discovery d WHERE d.content_id=c.id
             AND d.collection_source_id=ANY($1::uuid[]) AND ${allowed})`, params);
      watch = watchlistCounts(dailyBuckets, to, await readContentRevision(client), tail.today, tail.total - tail.today);
    }
    // Rank narrow ids once per resolution. Fetch body text only for the bounded sample.
    const values: unknown[] = [sourceIds, from, to, h6From];
    const visible = visibility.contains(value => `$${values.push(value)}`, "d.content_id");
    const { rows: samples } = await client.query<{
      size: string; bucket: Date; platform: string; title: string | null; excerpt: string | null; hashtags: string[];
    }>(
      `WITH eligible AS MATERIALIZED (
         SELECT c.id, p.code AS platform, COALESCE(c.created_at_source,c.first_seen_at) AS ts, md5(c.id::text) AS sample_key
         FROM content c JOIN source p ON p.id=c.source_id
         WHERE c.availability='available' AND COALESCE(c.created_at_source,c.first_seen_at)>=$2
           AND COALESCE(c.created_at_source,c.first_seen_at)<$3 AND EXISTS(
             SELECT 1 FROM content_discovery d WHERE d.content_id=c.id AND d.collection_source_id=ANY($1::uuid[]) AND ${visible})
       ), ranked AS (
         SELECT id, platform, size, bucket,
           ROW_NUMBER() OVER(PARTITION BY size,bucket,platform ORDER BY sample_key) AS rank
         FROM eligible CROSS JOIN LATERAL (VALUES
           ('1d', date_trunc('day',ts,'UTC')),
           ('6h', date_bin('6 hours',ts,'2000-01-01'::timestamptz))
         ) bins(size,bucket) WHERE size='1d' OR ts>=$4
       )
       SELECT r.size,r.bucket,r.platform,c.title,LEFT(c.body_text,4000) AS excerpt,c.hashtags
       FROM ranked r JOIN content c ON c.id=r.id WHERE r.rank<=200
       ORDER BY r.size,r.bucket,r.platform,r.rank`, values);
    const grouped = new Map<string, typeof samples>();
    for (const row of samples) {
      const key = [row.size, row.bucket.toISOString(), row.platform].join(":");
      const list = grouped.get(key) ?? [];
      list.push(row);
      grouped.set(key, list);
    }
    const excludedTerms = targets.map(t => t.target_value);
    const terms = new Map([...grouped].map(([key, docs]) => [key, extractCooccurringTerms(docs, excludedTerms, 15)]));
    const rows: UpsertBucketRow[] = [
      ...dailyBuckets.map((stats) => ({ bucketAt: stats.bucketAt, bucketSize: "1d" as const,
        scopeKind: "monitor" as const, scopeId: monitorId, platform: stats.platform, stats, topTerms: terms.get("1d:" + stats.bucketAt + ":" + stats.platform) ?? [] })),
      ...h6Buckets.map((stats) => ({ bucketAt: stats.bucketAt, bucketSize: "6h" as const,
        scopeKind: "monitor" as const, scopeId: monitorId, platform: stats.platform, stats, topTerms: terms.get("6h:" + stats.bucketAt + ":" + stats.platform) ?? [] })),
    ];
    await client.query("COMMIT");
    inTransaction = false;

    // Only publish the version actually consumed, after checking the current
    // configuration, source revisions and owner's role without holding source locks.
    await client.query("BEGIN");
    inTransaction = true;
    await client.query("SELECT id FROM intel_monitor WHERE id=$1 FOR UPDATE", [monitorId]);
    const current = await readRollupInput(client, monitorId);
    const currentOwner = current ? await getUserRoleStatus(client, current.owner_user_id) : undefined;
    if (!current || JSON.stringify(current.input) !== JSON.stringify(input.input) ||
        current.owner_user_id !== input.owner_user_id || currentOwner?.role !== owner?.role || currentOwner?.status !== owner?.status) {
      await client.query("ROLLBACK");
      inTransaction = false;
      return 0;
    }
    await client.query("DELETE FROM intel_rollup_bucket WHERE scope_kind='monitor' AND scope_id=$1", [monitorId]);
    await upsertRollupBuckets(client, rows);
    await client.query(`UPDATE intel_monitor SET rollup_input=$2::jsonb, rollup_owner_role=$3,
      rollup_snapshot_at=$4, rollup_start_at=$5, rollup_6h_start_at=$6, rollup_refreshed_at=now() WHERE id=$1`,
    [monitorId, JSON.stringify({ ...input.input, watch }), ownerRole, to, from, h6From]);
    await client.query("COMMIT");
    inTransaction = false;
    return rows.length;
  } catch (error) {
    if (inTransaction) await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    let releaseError: Error | undefined;
    if (locked) {
      try {
        await client.query("SELECT pg_advisory_unlock(hashtextextended('intel-rollup:' || $1, 0))", [monitorId]);
      } catch (error) {
        releaseError = error instanceof Error ? error : new Error("Could not release monitor refresh lock");
      }
    }
    client.release(releaseError);
  }
}

export async function completedRollupBuckets(
  client: PoolClient, actor: Actor, monitorId: string, from: Date, to: Date, bucketSize: "6h" | "1d",
): Promise<{ from: Date; to: Date; asOf: Date; buckets: RawBucketStats[] } | null> {
  const { rows: [state] } = await client.query<{
    rollup_snapshot_at: Date | null; rollup_start_at: Date | null; rollup_6h_start_at: Date | null;
  }>(
    `SELECT m.rollup_snapshot_at, m.rollup_start_at, m.rollup_6h_start_at FROM intel_monitor m
     WHERE m.id=$1 AND m.owner_user_id=$2 AND m.rollup_owner_role=$3
       AND (m.rollup_input - 'watch')=${rollupInputSql} AND m.rollup_snapshot_at >= $4::timestamptz-interval '10 minutes'`,
    [monitorId, actor.userId, actor.role, to],
  );
  const start = bucketSize === "6h" ? state?.rollup_6h_start_at : state?.rollup_start_at;
  if (!state?.rollup_snapshot_at || !start) return null;
  const step = (bucketSize === "6h" ? 6 : 24) * 3_600_000;
  const startMs = Math.max(Math.ceil(from.getTime() / step) * step, start.getTime());
  const endMs = Math.floor(Math.min(to.getTime(), state.rollup_snapshot_at.getTime()) / step) * step;
  if (endMs <= startMs) return null;
  const { rows } = await client.query<{
    bucket_at: Date; platform: ContentPlatform; post_count: number; comment_count: number; unique_authors: number;
    sum_score: string; sum_comments: string; sum_views: string; sum_likes: string; sum_reposts: string; sum_bookmarks: string;
    score_sample_size: number; comments_sample_size: number; views_sample_size: number; likes_sample_size: number;
    engagement_sample_size: number; engagement_rate_sample_size: number; avg_engagement_rate: number | null;
    p90_engagement: number | null; intent_counts: Record<string, number>;
    top_domains: Array<{ domain: string; count: number; totalEngagement: number }>;
    summary_json: { medianScore?: number | null; p90Score?: number | null; excludedTop1Score?: number | null; repostCount?: number } | null;
  }>(
    `SELECT bucket_at, platform, post_count, comment_count, unique_authors, sum_score, sum_comments,
      sum_views, sum_likes, sum_reposts, sum_bookmarks, score_sample_size, comments_sample_size, views_sample_size,
      likes_sample_size, engagement_sample_size, engagement_rate_sample_size, avg_engagement_rate, p90_engagement,
      intent_counts, top_domains, summary_json FROM intel_rollup_bucket WHERE scope_kind='monitor' AND scope_id=$1 AND bucket_size=$2
      AND bucket_at >= $3 AND bucket_at < $4 ORDER BY bucket_at, platform`,
    [monitorId, bucketSize, new Date(startMs), new Date(endMs)],
  );
  return {
    from: new Date(startMs), to: new Date(endMs), asOf: state.rollup_snapshot_at,
    buckets: rows.map((r) => ({
      bucketAt: r.bucket_at.toISOString(), platform: r.platform, postCount: r.post_count, commentCount: r.comment_count,
      uniqueAuthors: r.unique_authors, sumScore: Number(r.sum_score), sumComments: Number(r.sum_comments),
      sumViews: Number(r.sum_views), sumLikes: Number(r.sum_likes), sumReposts: Number(r.sum_reposts),
      sumBookmarks: Number(r.sum_bookmarks), scoreSampleSize: r.score_sample_size, commentsSampleSize: r.comments_sample_size,
      viewsSampleSize: r.views_sample_size, likesSampleSize: r.likes_sample_size, engagementSampleSize: r.engagement_sample_size,
      engagementRateSampleSize: r.engagement_rate_sample_size, avgEngagementRate: r.avg_engagement_rate,
      p90Engagement: r.p90_engagement,
      medianScore: r.summary_json?.medianScore ?? null,
      p90Score: r.summary_json?.p90Score ?? null,
      excludedTop1Score: r.summary_json?.excludedTop1Score ?? null,
      repostCount: r.summary_json?.repostCount ?? 0,
      intentCounts: r.intent_counts, topDomains: r.top_domains,
    })),
  };
}

export async function pendingRollupMonitors(pool: Pool, limit: number, excluded: readonly string[] = []): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT m.id FROM intel_monitor m
     WHERE NOT (m.id=ANY($2::uuid[])) AND
       ((m.rollup_input - 'watch') IS DISTINCT FROM ${rollupInputSql}
         OR m.rollup_refreshed_at < now()-interval '10 minutes')
     ORDER BY m.rollup_refreshed_at ASC NULLS FIRST, m.id LIMIT $1`, [limit, excluded],
  );
  return rows.map((row) => row.id);
}

export async function refreshRollupsForSource(pool: Pool, sourceId: string): Promise<void> {
  const { rows } = await pool.query<{ monitor_id: string }>(
    "SELECT monitor_id FROM intel_monitor_source WHERE collection_source_id=$1",
    [sourceId],
  );
  for (const r of rows) {
    await refreshMonitorRollups(pool, r.monitor_id, 14);
  }
}
