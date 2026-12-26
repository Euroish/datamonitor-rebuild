import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { AnalyticsModule, AnalyticsTrendPoint } from "../../../packages/contracts/src/analytics";
import { compileAnalyticsScope } from "../content/index";
import { REDDIT_FOUNDED_AT } from "../../shared/analytics-scope";
import { resolveAnalyticsScopeAccess } from "./scope";
import { computeScopeOutlierSummarySql } from "./trends-outliers";

type TrendParams = Extract<AnalyticsModule, { id: "trends" }>["parameters"];

export function resolveTrendStepMs(bucket?: "1h" | "6h" | "1d" | "1w"): number {
  if (bucket === "1h") return 3_600_000;
  if (bucket === "6h") return 21_600_000;
  if (bucket === "1w") return 604_800_000;
  return 86_400_000;
}

export function annotateTrendAnomalies<T extends { count: number }>(points: readonly T[], sensitivity?: number) {
  const counts = points.map((point) => point.count).sort((a, b) => a - b);
  const middle = Math.floor(counts.length / 2);
  const median = counts[middle] ?? 0;
  const deviations = counts.map((count) => Math.abs(count - median)).sort((a, b) => a - b);
  const mad = deviations[middle] ?? 0;
  const threshold = (sensitivity ?? 3) * Math.max(1, mad);

  return points.map((point) => {
    const deviation = point.count - median;
    return {
      ...point,
      robustZ: mad ? Number(((0.6745 * deviation) / mad).toFixed(4)) : null,
      isAnomaly: points.length >= 4 && Math.abs(deviation) > threshold,
    };
  });
}

export async function computeExactTrendsSql(
  db: Pool | PoolClient,
  actor: Actor,
  scope: Awaited<ReturnType<typeof compileAnalyticsScope>>,
  params: TrendParams = {},
  options: { includeUniverseDenominator?: boolean } = {},
): Promise<Record<string, unknown>> {
  const { cteSql, compiled } = scope;
  const gran = params.granularity ?? params.bucket ?? "1d";
  const stepMs = resolveTrendStepMs(gran), stepSec = stepMs / 1000;

  const { rows: bucketRows } = await db.query<{
    bucket: Date; count: number; post_count: number; comment_count: number;
    new_thread_comments: number; old_thread_comments: number;
    unique_authors: number; posters_only: number; commenters_only: number; both_roles: number; unknown_authors: number;
    sum_score: string | null; median_score: number | null; p90_score: number | null; scored_count: number;
    sum_comments: string | null; comments_sample_size: number; sum_likes: string | null; sum_reposts: string | null; repost_count: number;
    excluded_top1_score: string | null; excluded_top3_score: string | null;
    top_post: { id: string; title: string | null; score: number } | null; velocity_per_hour: number | null;
  }>(
    `${cteSql},
     enriched AS MATERIALIZED (
       SELECT to_timestamp(floor(extract(epoch FROM s.ts)/${stepSec})*${stepSec}) AS bucket,
         c.id, s.platform, c.kind, c.title, c.author_handle, c.source_id, s.ts,
         COALESCE(c.metric_score, c.metric_likes) AS primary_score, c.metric_comments, c.metric_likes, c.metric_reposts,
         COALESCE((c.platform_details->>'isRepost')::boolean,false)
           OR EXISTS(SELECT 1 FROM jsonb_array_elements(c.content_references) rp(v) WHERE rp.v->>'relation'='repost') AS is_repost,
         CASE WHEN c.kind='comment' THEN jsonb_path_query_first(c.content_references,'$[*] ? (@.relation == "thread_root" && @.kind == "post").externalId') #>> '{}' END AS root_ext
       FROM scoped_content s JOIN content c ON c.id=s.id WHERE s.ts IS NOT NULL
     ),
     root_times AS MATERIALIZED (
       SELECT r.source_id, r.external_id, r.created_at_source FROM content r
       WHERE r.kind='post' AND r.external_id IN (SELECT DISTINCT root_ext FROM enriched WHERE root_ext IS NOT NULL)
     ),
     ranked AS MATERIALIZED (
       SELECT e.*, rt.created_at_source AS root_published_at,
         CASE WHEN e.kind<>'comment' AND e.primary_score IS NOT NULL THEN ROW_NUMBER() OVER(PARTITION BY e.bucket ORDER BY e.primary_score DESC, e.id) END AS rn_score
       FROM enriched e LEFT JOIN root_times rt ON rt.source_id=e.source_id AND rt.external_id=e.root_ext
     ),
     author_bucket AS (
       SELECT bucket, COUNT(*)::int AS unique_authors,
         COUNT(*) FILTER(WHERE has_post AND NOT has_comment)::int AS posters_only,
         COUNT(*) FILTER(WHERE has_comment AND NOT has_post)::int AS commenters_only,
         COUNT(*) FILTER(WHERE has_post AND has_comment)::int AS both_roles
       FROM (
         SELECT bucket, platform||':'||lower(author_handle) AS akey, BOOL_OR(kind<>'comment') AS has_post, BOOL_OR(kind='comment') AS has_comment
         FROM ranked WHERE author_handle IS NOT NULL GROUP BY 1,2
       ) ar GROUP BY bucket
     ),
     vel AS (
       SELECT r.bucket,
         PERCENTILE_CONT(0.5) WITHIN GROUP(ORDER BY (o2.val-o1.val)/GREATEST(EXTRACT(EPOCH FROM (o2.at-o1.at))/3600.0,0.05))::float8 AS velocity_per_hour
       FROM ranked r
       JOIN LATERAL (SELECT o.source_observed_at AS at, COALESCE((o.metrics->>'reddit.score')::float8,(o.metrics->>'x.likes')::float8) AS val FROM content_observation o WHERE o.content_id=r.id AND o.source_observed_at IS NOT NULL ORDER BY o.source_observed_at ASC LIMIT 1) o1 ON o1.val IS NOT NULL
       JOIN LATERAL (SELECT o.source_observed_at AS at, COALESCE((o.metrics->>'reddit.score')::float8,(o.metrics->>'x.likes')::float8) AS val FROM content_observation o WHERE o.content_id=r.id AND o.source_observed_at>o1.at ORDER BY o.source_observed_at DESC LIMIT 1) o2 ON o2.val IS NOT NULL
       WHERE r.kind<>'comment' GROUP BY r.bucket
     )
     SELECT r.bucket, COUNT(*)::int AS count,
       COUNT(*) FILTER(WHERE r.kind<>'comment')::int AS post_count,
       COUNT(*) FILTER(WHERE r.kind='comment')::int AS comment_count,
       COUNT(*) FILTER(WHERE r.kind='comment' AND r.root_published_at>=r.bucket)::int AS new_thread_comments,
       COUNT(*) FILTER(WHERE r.kind='comment' AND r.root_published_at<r.bucket)::int AS old_thread_comments,
       COALESCE(ab.unique_authors,0) AS unique_authors, COALESCE(ab.posters_only,0) AS posters_only,
       COALESCE(ab.commenters_only,0) AS commenters_only, COALESCE(ab.both_roles,0) AS both_roles,
       COUNT(*) FILTER(WHERE r.author_handle IS NULL)::int AS unknown_authors,
       SUM(r.primary_score) FILTER(WHERE r.kind<>'comment' AND r.primary_score IS NOT NULL)::text AS sum_score,
       PERCENTILE_CONT(0.5) WITHIN GROUP(ORDER BY r.primary_score) FILTER(WHERE r.kind<>'comment' AND r.primary_score IS NOT NULL)::float8 AS median_score,
       PERCENTILE_CONT(0.9) WITHIN GROUP(ORDER BY r.primary_score) FILTER(WHERE r.kind<>'comment' AND r.primary_score IS NOT NULL)::float8 AS p90_score,
       COUNT(r.primary_score) FILTER(WHERE r.kind<>'comment')::int AS scored_count,
       SUM(r.metric_comments) FILTER(WHERE r.kind<>'comment' AND r.metric_comments IS NOT NULL)::text AS sum_comments,
       COUNT(r.metric_comments) FILTER(WHERE r.kind<>'comment')::int AS comments_sample_size,
       SUM(r.metric_likes) FILTER(WHERE r.kind<>'comment' AND r.metric_likes IS NOT NULL)::text AS sum_likes,
       SUM(r.metric_reposts) FILTER(WHERE r.kind<>'comment' AND r.metric_reposts IS NOT NULL)::text AS sum_reposts,
       COUNT(*) FILTER(WHERE r.is_repost)::int AS repost_count,
       COALESCE(SUM(r.primary_score) FILTER(WHERE r.kind<>'comment' AND r.primary_score IS NOT NULL AND r.rn_score>1),0)::text AS excluded_top1_score,
       COALESCE(SUM(r.primary_score) FILTER(WHERE r.kind<>'comment' AND r.primary_score IS NOT NULL AND r.rn_score>3),0)::text AS excluded_top3_score,
       (ARRAY_AGG(jsonb_build_object('id',r.id,'title',r.title,'score',r.primary_score) ORDER BY r.primary_score DESC,r.id) FILTER(WHERE r.kind<>'comment' AND r.primary_score IS NOT NULL))[1] AS top_post,
       vel.velocity_per_hour
     FROM ranked r LEFT JOIN author_bucket ab ON ab.bucket=r.bucket LEFT JOIN vel ON vel.bucket=r.bucket
     GROUP BY r.bucket, ab.unique_authors, ab.posters_only, ab.commenters_only, ab.both_roles, vel.velocity_per_hour
     ORDER BY r.bucket`, compiled.values);

  const { totalCount, outliers } = await computeScopeOutlierSummarySql(db, scope);
  const from = Date.parse(scope.resolvedWindow.from), to = Date.parse(scope.resolvedWindow.to);
  const byBucket = new Map(bucketRows.map((r) => [r.bucket.getTime(), r]));
  let previous: number | null = null;
  const prevByOffset = new Map<number, number>();
  if (params.baseline !== "none" && (!scope.coverageAll || from - (to - from) >= Date.parse(REDDIT_FOUNDED_AT))) {
    const prevFromMs = from - (to - from);
    const prevScope = await compileAnalyticsScope(db, actor, { ...scope.scope, window: { from: new Date(prevFromMs).toISOString(), to: new Date(from).toISOString() } }, resolveAnalyticsScopeAccess, new Date(scope.snapshotAt), { coverageAll: scope.coverageAll });
    const prevRes = await db.query<{ bucket: Date; count: number }>(`${prevScope.cteSql} SELECT to_timestamp(floor(extract(epoch FROM ts)/${stepSec})*${stepSec}) AS bucket,COUNT(*)::int count FROM scoped_content WHERE ts IS NOT NULL GROUP BY 1`, prevScope.compiled.values);
    // Window predicates exclude null timestamps; each record belongs to one bucket.
    previous = prevRes.rows.reduce((sum, row) => sum + row.count, 0);
    const alignedStart = Math.floor(prevFromMs / stepMs) * stepMs;
    for (const r of prevRes.rows) prevByOffset.set(Math.round((r.bucket.getTime() - alignedStart) / stepMs), r.count);
  }

  const univByBucket = new Map<number, number>();
  if (options.includeUniverseDenominator && scope.scope.query) {
    const dScope = await compileAnalyticsScope(db, actor, { ...scope.scope, query: undefined }, resolveAnalyticsScopeAccess, new Date(scope.snapshotAt), { coverageAll: scope.coverageAll });
    const dRows = await db.query<{ bucket: Date; post_count: number }>(`${dScope.cteSql} SELECT to_timestamp(floor(extract(epoch FROM ts)/${stepSec})*${stepSec}) AS bucket,COUNT(*) FILTER(WHERE kind<>'comment')::int post_count FROM scoped_content WHERE ts IS NOT NULL GROUP BY 1`, dScope.compiled.values);
    for (const r of dRows.rows) univByBucket.set(r.bucket.getTime(), r.post_count);
  }

  const rawPoints: AnalyticsTrendPoint[] = [];
  let idx = 0;
  for (let at = Math.floor(from / stepMs) * stepMs; at < to; at += stepMs, idx++) {
    const r = byBucket.get(at), scoredCount = r?.scored_count ?? 0, postCount = r?.post_count ?? 0;
    const univ = options.includeUniverseDenominator && scope.scope.query ? (univByBucket.get(at) ?? 0) : null;
    rawPoints.push({
      bucket: new Date(at).toISOString(), count: r?.count ?? 0, postCount, commentCount: r?.comment_count ?? 0,
      newThreadCommentCount: r?.new_thread_comments ?? 0, oldThreadCommentCount: r?.old_thread_comments ?? 0,
      previousCount: previous !== null ? (prevByOffset.get(idx) ?? 0) : null,
      eligibleUniversePosts: univ, per1000Posts: univ !== null && univ > 0 ? Number(((postCount / univ) * 1000).toFixed(2)) : null,
      uniqueAuthors: r?.unique_authors ?? 0, postersOnly: r?.posters_only ?? 0, commentersOnly: r?.commenters_only ?? 0,
      bothPostAndComment: r?.both_roles ?? 0, unknownAuthors: r?.unknown_authors ?? 0,
      sumScore: scoredCount > 0 && r?.sum_score != null ? Number(r.sum_score) : null,
      medianScore: scoredCount > 0 && r?.median_score != null ? Number(r.median_score.toFixed(2)) : null,
      p90Score: scoredCount > 0 && r?.p90_score != null ? Number(r.p90_score.toFixed(2)) : null, scoredCount,
      sumComments: (r?.comments_sample_size ?? 0) > 0 && r?.sum_comments != null ? Number(r.sum_comments) : null,
      commentsSampleSize: r?.comments_sample_size ?? 0,
      sumLikes: r?.sum_likes != null ? Number(r.sum_likes) : null, sumReposts: r?.sum_reposts != null ? Number(r.sum_reposts) : null,
      repostCount: r?.repost_count ?? 0, observedVelocityPerHour: r?.velocity_per_hour != null ? Number(r.velocity_per_hour.toFixed(2)) : null,
      excludedTop1Score: scoredCount > 0 ? Number(r?.excluded_top1_score ?? 0) : null,
      excludedTop3Score: scoredCount > 0 ? Number(r?.excluded_top3_score ?? 0) : null, topPost: r?.top_post ?? null,
    });
  }

  const points = annotateTrendAnomalies(rawPoints, params.anomalySensitivity);

  const current = totalCount || points.reduce((sum, p) => sum + p.count, 0);
  return { granularity: gran, current, previous, deltaRatio: previous ? (current - previous) / Math.abs(previous) : null, baselineState: previous === null ? "unavailable" : previous === 0 ? (current ? "new" : "flat") : "ready", comparisonBasis: "stored_cohort", coverage: "authorized_stored_records", outliers, points };
}
