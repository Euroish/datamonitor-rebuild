import type { MonitorTrendDto } from "@contracts/intelligence";
import type {
  AnalyticsTrendPoint,
  CommunityStoredReport,
} from "@/api/contracts";
import type { ContributionSlice } from "../charts/ContributionWaterfallChart";
import type { DivergingStanceRow } from "../charts/DivergingStanceChart";
import type { MatrixHeatmapCell } from "../charts/MatrixHeatmapChart";
import type { QuantileDayBucket } from "../charts/QuantileBandChart";
import type { TvSeriesBucket } from "../tv/TvChartCanvas";

const DAY_MS = 86_400_000;

export function parseBucketTimeSec(bucket: string): number {
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(bucket) ? `${bucket}T00:00:00Z` : bucket;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

export function buildCalendarDays(fromIso: string, toIso: string): string[] {
  const start = Math.floor(Date.parse(fromIso.slice(0, 10) + "T00:00:00Z") / DAY_MS) * DAY_MS;
  const end = Date.parse(toIso);
  const days: string[] = [];
  for (let t = start; t < end && days.length < 400; t += DAY_MS) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return days;
}

/**
 * Converts a CommunityStoredReport into TradingView multi-pane buckets,
 * preserving unobserved calendar days as `value: null` (WhitespaceData).
 */
export function buildCommunityTvSeries(
  report: CommunityStoredReport,
  selectedDay?: string | null,
): {
  posts: TvSeriesBucket[];
  comments: TvSeriesBucket[];
  scores: TvSeriesBucket[];
} {
  const days = buildCalendarDays(report.window.from, report.window.to);
  const byDay = new Map(report.buckets.map((b) => [b.day, b]));
  const avgPrevPost =
    days.length > 0 && report.summary.previousPosts > 0
      ? Number((report.summary.previousPosts / days.length).toFixed(1))
      : null;

  const posts: TvSeriesBucket[] = [];
  const comments: TvSeriesBucket[] = [];
  const scores: TvSeriesBucket[] = [];

  days.forEach((day) => {
    const b = byDay.get(day);
    const timeSec = parseBucketTimeSec(day);
    const unobserved = !b || b.coverage === "unobserved";
    const topShare =
      b?.topScore && b.sumScore && b.scoredPosts > 1 && b.topScore.score > 0
        ? Math.round((b.topScore.score / b.sumScore) * 100)
        : null;
    const isSpike = topShare !== null && topShare >= 70;

    posts.push({
      bucket: day,
      timeSec,
      value: unobserved ? null : b.postCount,
      previousValue: avgPrevPost,
      volumeValue: unobserved ? null : b.commentCount,
      isAnomaly: isSpike || selectedDay === day,
      markerText: isSpike ? `首帖占评分 ${topShare}%` : null,
    });

    comments.push({
      bucket: day,
      timeSec,
      value: unobserved ? null : b.commentCount,
      volumeValue: unobserved ? null : b.sumComments,
      isAnomaly: selectedDay === day,
    });

    scores.push({
      bucket: day,
      timeSec,
      value: unobserved ? null : b.sumScore,
      secondaryValue: unobserved ? null : (b.excludedTop1Score ?? null),
      volumeValue: unobserved ? null : b.scoredPosts,
      isAnomaly: isSpike,
      markerText: isSpike && b?.topScore ? `峰值 ${b.topScore.score.toLocaleString("zh-CN")} 分` : null,
    });
  });

  return { posts, comments, scores };
}

export function buildCommunityContributionSlices(
  report: CommunityStoredReport,
  day?: string | null,
): { total: number; previous: number | null; unit: string; slices: ContributionSlice[] } {
  if (day) {
    const b = report.buckets.find((x) => x.day === day);
    if (b && b.sumScore !== null && b.sumScore > 0 && b.topScore) {
      const idx = report.buckets.indexOf(b);
      const prev = idx > 0 ? (report.buckets[idx - 1]?.sumScore ?? null) : null;
      const top1 = Math.max(0, b.topScore.score);
      const rest = Math.max(0, b.sumScore - top1);
      return {
        total: b.sumScore,
        previous: prev,
        unit: "分",
        slices: [
          {
            id: "head",
            label: `首帖 · ${b.topScore.title || b.topScore.id.slice(0, 8)}`,
            value: top1,
            isOutlierHead: true,
            contentId: b.topScore.id,
          },
          {
            id: "rest",
            label: `其余 ${Math.max(0, b.scoredPosts - 1)} 篇有观测帖`,
            value: rest,
          },
        ],
      };
    }
  }

  const topThreads = report.activity.top;
  const topSum = topThreads.reduce((s, t) => s + t.replies, 0);
  const totalReplies = topSum + report.activity.otherReplies + report.activity.ungrouped;
  if (totalReplies > 0 && topThreads.length > 0) {
    const first = topThreads[0]!;
    const mid = topThreads.slice(1, 3).reduce((s, t) => s + t.replies, 0);
    return {
      total: totalReplies,
      previous: report.summary.previousComments || null,
      unit: "条回复",
      slices: [
        {
          id: "head",
          label: `首串 · ${first.title || "最热讨论串"}`,
          value: first.replies,
          isOutlierHead: true,
          contentId: first.postId,
        },
        ...(mid > 0 ? [{ id: "top23", label: "第 2–3 活跃讨论串", value: mid }] : []),
        {
          id: "rest",
          label: "其余讨论与未归组回复",
          value: Math.max(0, totalReplies - first.replies - mid),
        },
      ],
    };
  }

  return {
    total: report.summary.postCount,
    previous: report.summary.previousPosts,
    unit: "帖",
    slices: [{ id: "all", label: "窗口内全部主帖", value: report.summary.postCount }],
  };
}

export function buildCommunityQuantileBuckets(
  report: CommunityStoredReport,
): QuantileDayBucket[] {
  return report.buckets
    .filter((b) => b.coverage !== "unobserved")
    .map((b) => {
      const fallbackMean =
        b.sumScore !== null && b.scoredPosts > 0 ? b.sumScore / b.scoredPosts : null;
      return {
        day: b.day,
        median: b.medianScore !== undefined ? b.medianScore : fallbackMean,
        p90:
          b.p90Score !== undefined
            ? b.p90Score
            : b.topScore?.score ?? fallbackMean,
        outlierScore: b.topScore?.score ?? null,
        outlierTitle: b.topScore?.title ?? null,
        outlierId: b.topScore?.id ?? null,
        observedCount: b.scoredPosts,
        totalCount: b.postCount,
      };
    });
}

export function buildPostingRhythmHeatmap(report: CommunityStoredReport): {
  rows: { key: string; label: string }[];
  cols: { key: string; label: string }[];
  cells: MatrixHeatmapCell[];
} {
  const dowOrder = [1, 2, 3, 4, 5, 6, 0];
  const dowNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const rows = dowOrder.map((d) => ({ key: String(d), label: dowNames[d]! }));
  const cols = Array.from({ length: 24 }, (_, h) => ({
    key: String(h),
    label: `${String(h).padStart(2, "0")}h`,
  }));
  const cells: MatrixHeatmapCell[] = report.postingHeatmap.map((h) => ({
    rowKey: String(h.dow),
    colKey: String(h.hour),
    value: h.count,
    secondaryText: `均互动 ${h.avgEngagement.toFixed(1)}`,
  }));
  return { rows, cols, cells };
}

export function buildMonitorTvSeries(
  trend: MonitorTrendDto,
  platform?: string,
): TvSeriesBucket[] {
  const { from, to } = trend.window;
  const start = Date.parse(from);
  const end = Date.parse(to);
  const aggregate = (rows: MonitorTrendDto["current"]) => {
    const byDay = new Map<number, { posts: number; comments: number | null }>();
    for (const row of rows) {
      if (platform && row.platform !== platform) continue;
      const at = Date.parse(row.bucketAt);
      const day = byDay.get(at) ?? { posts: 0, comments: null };
      day.posts += row.postCount;
      if (row.sumComments !== null) day.comments = (day.comments ?? 0) + row.sumComments;
      byDay.set(at, day);
    }
    return byDay;
  };
  const current = aggregate(trend.current);
  const previous = aggregate(trend.previous);
  return buildCalendarDays(from, to).map((day) => {
    const at = Date.parse(day);
    const row = current.get(at);
    return {
      bucket: day,
      timeSec: at / 1000,
      value: row?.posts ?? null,
      previousValue: previous.get(at - (end - start))?.posts ?? null,
      volumeValue: row?.comments ?? null,
      isPartial: at < start || at + DAY_MS > end,
    };
  });
}

export function buildAnalyticsTvSeries(
  points: readonly AnalyticsTrendPoint[],
): { countSeries: TvSeriesBucket[]; intensitySeries: TvSeriesBucket[] } {
  const countSeries: TvSeriesBucket[] = points.map((p) => ({
    bucket: p.bucket,
    timeSec: parseBucketTimeSec(p.bucket),
    value: p.count,
    previousValue: p.previousCount ?? null,
    secondaryValue: p.excludedTop1Score ?? null,
    volumeValue: p.uniqueAuthors ?? p.commentCount ?? null,
    isAnomaly: Boolean(p.isAnomaly),
    markerText: p.isAnomaly
      ? p.topPost?.title
        ? `异动 · ${p.topPost.title.slice(0, 18)}`
        : "显著异动"
      : null,
  }));

  const intensitySeries: TvSeriesBucket[] = points.map((p) => ({
    bucket: p.bucket,
    timeSec: parseBucketTimeSec(p.bucket),
    value: p.per1000Posts ?? null,
    volumeValue: p.eligibleUniversePosts ?? null,
    isAnomaly: Boolean(p.isAnomaly),
  }));

  return { countSeries, intensitySeries };
}

export function buildDivergingStanceRows(
  stance: readonly { target: string; counts: Record<string, number> }[],
  overallCounts: readonly { label: string; count: number }[],
): DivergingStanceRow[] {
  const rows: DivergingStanceRow[] = stance.map((s) => ({
    key: `stance:${s.target}`,
    target: s.target,
    support: (s.counts.support ?? 0) + (s.counts.positive ?? 0),
    mixed: (s.counts.mixed ?? 0) + (s.counts.neutral ?? 0),
    oppose: (s.counts.oppose ?? 0) + (s.counts.negative ?? 0),
    supportNodeId: `stance:${s.target}`,
    opposeNodeId: `stance:${s.target}`,
    fallbackNodeId: `stance:${s.target}`,
  }));

  const pos = overallCounts.find((c) => c.label === "positive")?.count ?? 0;
  const neu = overallCounts.find((c) => c.label === "neutral")?.count ?? 0;
  const neg = overallCounts.find((c) => c.label === "negative")?.count ?? 0;
  if (pos + neu + neg > 0) {
    rows.unshift({
      key: "overall-sentiment",
      target: "全样本整体情绪",
      support: pos,
      mixed: neu,
      oppose: neg,
      supportNodeId: "sentiment:positive",
      opposeNodeId: "sentiment:negative",
      fallbackNodeId: "sentiment:neutral",
    });
  }
  return rows;
}
