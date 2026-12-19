import type { Pool, PoolClient } from "pg";
import type { AnalyticsOutlierSummary } from "../../../packages/contracts/src/analytics";
import type { compileAnalyticsScope } from "../content/index";

export interface RawOutlierAggregate {
  total_count: number;
  scored_posts: number;
  total_score: string | null;
  sum_abs_score: string;
  top1_score: string | null;
  top3_score: string | null;
  excl_top1_score: string | null;
  excl_top3_score: string | null;
  pareto: Array<{ authorKey: string; count: number; scoreSum: number }> | null;
}

export function buildOutlierSummaryFromRow(outlierRow?: RawOutlierAggregate): {
  totalCount: number;
  outliers: AnalyticsOutlierSummary;
} {
  const totalCount = outlierRow?.total_count ?? 0;
  const scoredPosts = outlierRow?.scored_posts ?? 0;
  const totalScore = scoredPosts > 0 && outlierRow?.total_score != null ? Number(outlierRow.total_score) : null;
  // Guard non-positive totalScore per product.md §4.2
  const posDenom = totalScore !== null && totalScore > 0 ? totalScore : null;
  const paretoRaw = outlierRow?.pareto ?? [];
  const docDenom = Math.max(1, totalCount);
  let cumC = 0, cumS = 0;
  const paretoAuthors: AnalyticsOutlierSummary["paretoAuthors"] = paretoRaw.map((a, i) => {
    cumC += a.count;
    cumS += a.scoreSum;
    return {
      rank: i + 1,
      authorKey: a.authorKey,
      count: a.count,
      scoreSum: a.scoreSum,
      cumulativeCountPct: Number(((cumC / docDenom) * 100).toFixed(1)),
      cumulativeScorePct: posDenom !== null ? Number(((cumS / posDenom) * 100).toFixed(1)) : null,
    };
  });

  const outliers: AnalyticsOutlierSummary = {
    top1PostSharePct: posDenom !== null && outlierRow?.top1_score != null ? Number(((Number(outlierRow.top1_score) / posDenom) * 100).toFixed(1)) : null,
    top3PostSharePct: posDenom !== null && outlierRow?.top3_score != null ? Number(((Number(outlierRow.top3_score) / posDenom) * 100).toFixed(1)) : null,
    excludedTop1TotalScore: scoredPosts > 0 ? Number(outlierRow?.excl_top1_score ?? 0) : null,
    excludedTop3TotalScore: scoredPosts > 0 ? Number(outlierRow?.excl_top3_score ?? 0) : null,
    top1AuthorSharePct: paretoRaw.length ? Number(((paretoRaw[0].count / docDenom) * 100).toFixed(1)) : null,
    top3AuthorSharePct: paretoRaw.length ? Number(((paretoRaw.slice(0, 3).reduce((s, x) => s + x.count, 0) / docDenom) * 100).toFixed(1)) : null,
    sumAbsScore: Number(outlierRow?.sum_abs_score ?? 0),
    paretoAuthors,
  };

  return { totalCount, outliers };
}

export async function computeScopeOutlierSummarySql(
  db: Pool | PoolClient,
  scope: Awaited<ReturnType<typeof compileAnalyticsScope>>,
): Promise<{ totalCount: number; outliers: AnalyticsOutlierSummary }> {
  const { cteSql, compiled } = scope;
  const { rows: [outlierRow] } = await db.query<RawOutlierAggregate>(
    `${cteSql},
     posts AS (
       SELECT c.id, s.platform, c.kind, c.author_handle, COALESCE(c.metric_score,c.metric_likes) AS primary_score,
         CASE WHEN c.kind<>'comment' AND COALESCE(c.metric_score,c.metric_likes) IS NOT NULL THEN ROW_NUMBER() OVER(ORDER BY COALESCE(c.metric_score,c.metric_likes) DESC, c.id) END AS rn
       FROM scoped_content s JOIN content c ON c.id=s.id
     ),
     authors AS (
       SELECT platform||':'||lower(author_handle) AS "authorKey", COUNT(*)::int AS count,
         COALESCE(SUM(primary_score) FILTER(WHERE kind<>'comment' AND primary_score IS NOT NULL),0)::float8 AS "scoreSum"
       FROM posts WHERE author_handle IS NOT NULL GROUP BY 1 ORDER BY count DESC,"scoreSum" DESC,1 ASC LIMIT 15
     )
     SELECT COUNT(*)::int AS total_count, COUNT(primary_score) FILTER(WHERE kind<>'comment')::int AS scored_posts,
       SUM(primary_score) FILTER(WHERE kind<>'comment' AND primary_score IS NOT NULL)::text AS total_score,
       COALESCE(SUM(ABS(primary_score)) FILTER(WHERE kind<>'comment' AND primary_score IS NOT NULL),0)::text AS sum_abs_score,
       SUM(primary_score) FILTER(WHERE rn=1)::text AS top1_score, SUM(primary_score) FILTER(WHERE rn<=3)::text AS top3_score,
       COALESCE(SUM(primary_score) FILTER(WHERE kind<>'comment' AND primary_score IS NOT NULL AND rn>1),0)::text AS excl_top1_score,
       COALESCE(SUM(primary_score) FILTER(WHERE kind<>'comment' AND primary_score IS NOT NULL AND rn>3),0)::text AS excl_top3_score,
       (SELECT jsonb_agg(a) FROM authors a) AS pareto
     FROM posts`,
    compiled.values,
  );
  return buildOutlierSummaryFromRow(outlierRow);
}
