export const DAY = 86400000;
export type Range = { from: string; to: string };
export type Point = {
  day: string;
  postCount: number;
  commentCount: number;
  sumComments: number | null;
};
export type Stored = {
  subreddit: string;
  window: Range & { previousFrom: string; timeBasis: string };
  summary: {
    postCount: number;
    commentCount: number;
    uniqueAuthors: number;
    replyAuthors: number;
    postsWithReplies: number;
    totalComments: number | null;
    reportedPosts: number;
    subscribers: number | null;
    latestAt: string | null;
    fallbackCount: number;
    previousPosts: number;
    previousComments: number;
  };
  trend: Point[];
  flairs: { flair: string; count: number; days: Record<string, number> }[];
  postingHeatmap: {
    dow: number;
    hour: number;
    count: number;
    avgEngagement: number;
  }[];
  topAuthors: { handle: string; postCount: number }[];
  commentHighlights: {
    id: string;
    postId: string;
    title: string | null;
    score: number;
    sampleCount: number;
    excerpt: string;
  }[];
  discussion?: {
    sampled: number;
    topics: { term: string; count: number; examples: { id: string; title: string }[] }[];
  };
  topPosts: {
    id: string;
    title: string | null;
    metricScore: number | null;
    metricComments: number | null;
    eventAt: string;
  }[];
};
export type Published = {
  subreddit: string;
  public: true;
  window: Range;
  buckets: { day: string; count: number }[];
  evidence: {
    id: string;
    title: string | null;
    url: string | null;
    excerpt: string | null;
    eventAt: string;
  }[];
};
export type Report = Stored | Published;
export function communityName(raw: string) {
  return raw
    .trim()
    .match(
      /^(?:(?:https?:\/\/)?(?:(?:www|old|new)\.)?reddit\.com\/r\/|\/?r\/)?([a-z0-9_]{2,21})\/?(?:[?#].*)?$/i,
    )?.[1]
    ?.toLowerCase();
}
export function points(r: Report): Point[] {
  return "public" in r
    ? r.buckets.map((b) => ({
        day: b.day,
        postCount: b.count,
        commentCount: 0,
        sumComments: null,
      }))
    : r.trend;
}
export function withinDay(window: Range, day: string) {
  const start = Date.parse(day + "T00:00:00Z");
  return {
    from: new Date(Math.max(start, Date.parse(window.from))).toISOString(),
    to: new Date(Math.min(start + DAY, Date.parse(window.to))).toISOString(),
  };
}
export function coverage(r: Report) {
  const days = points(r);
  const start = Date.parse(r.window.from.slice(0, 10));
  const length = Math.ceil((Date.parse(r.window.to) - start) / DAY);
  return {
    last: days.at(-1)?.day,
    partial: days.length,
    missing: length - days.length,
  };
}
export function compareTags(reports: Stored[]) {
  const dates = reports.map(
    (r) => new Set(r.trend.filter((p) => p.postCount).map((p) => p.day)),
  );
  const common = [...dates[0]!].filter((day) =>
    dates.every((set) => set.has(day)),
  );
  const labels = new Set(reports.flatMap((r) => r.flairs.map((t) => t.flair)));
  const rows = [...labels].map((label) => ({
    label,
    cells: reports.map((r) => {
      const tag = r.flairs.find((f) => f.flair === label);
      if (!tag) return null;
      const days = common.length ? common : Object.keys(tag.days);
      const count = days.reduce((sum, d) => sum + (tag.days[d] ?? 0), 0);
      const total = common.length
        ? r.trend.reduce(
            (n, p) => n + (common.includes(p.day) ? p.postCount : 0),
            0,
          )
        : r.summary.postCount;
      return { count, total, rate: Math.round((1000 * count) / total) };
    }),
  }));
  return { common, rows };
}
