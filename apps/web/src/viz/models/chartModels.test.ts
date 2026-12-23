import { describe, expect, it } from "vitest";
import type { CommunityStoredReport } from "@/api/contracts";
import {
  buildAnalyticsTvSeries,
  buildCalendarDays,
  buildCommunityContributionSlices,
  buildCommunityQuantileBuckets,
  buildCommunityTvSeries,
  buildDivergingStanceRows,
  buildMonitorTvSeries,
  parseBucketTimeSec,
} from "./chartModels";

const fixtureReport: CommunityStoredReport = {
  subreddit: "books",
  window: {
    from: "2026-12-16T00:00:00.000Z",
    to: "2026-12-19T00:00:00.000Z",
    previousFrom: "2026-12-13T00:00:00.000Z",
    timeBasis: "published",
  },
  version: "a".repeat(32),
  activity: {
    threadCount: 4,
    otherReplies: 30,
    ungrouped: 10,
    top: [
      { postId: "p1", title: "Anna's Archive discussion", replies: 50, replyId: "r1", excerpt: "quote" },
      { postId: "p2", title: "Thread 2", replies: 34, replyId: "r2", excerpt: null },
      { postId: "p3", title: "Thread 3", replies: 24, replyId: "r3", excerpt: null },
    ],
  },
  supply: {
    posts: { observedDays: 2, latestPublishedAt: "2026-12-17T12:00:00Z", latestFirstSeenAt: "2026-12-17T12:00:00Z", lateCount: 0 },
    comments: { observedDays: 2, latestPublishedAt: "2026-12-17T12:00:00Z", latestFirstSeenAt: "2026-12-17T12:00:00Z", lateCount: 0 },
  },
  collectionState: "collecting",
  summary: {
    postCount: 25,
    commentCount: 148,
    uniqueAuthors: 20,
    replyAuthors: 90,
    postsWithReplies: 12,
    totalComments: 420,
    reportedPosts: 24,
    subscribers: 2400000,
    latestAt: "2026-12-17T12:00:00Z",
    fallbackCount: 0,
    previousPosts: 30,
    previousComments: 120,
  },
  trend: [
    { day: "2026-12-16", postCount: 12, commentCount: 40, sumComments: 110 },
    { day: "2026-12-17", postCount: 13, commentCount: 108, sumComments: 310 },
  ],
  buckets: [
    {
      day: "2026-12-16",
      postCount: 12,
      commentCount: 40,
      coverage: "partial",
      lateCount: 0,
      postLateCount: 0,
      commentLateCount: 0,
      sumComments: 110,
      sumScore: 2400,
      scoredPosts: 12,
      reportedPosts: 12,
      topScore: { id: "p0", title: "Daily thread", score: 600 },
      medianScore: 85,
      p90Score: 410,
    },
    {
      day: "2026-12-17",
      postCount: 13,
      commentCount: 108,
      coverage: "partial",
      lateCount: 0,
      postLateCount: 0,
      commentLateCount: 0,
      sumComments: 310,
      sumScore: 31858,
      scoredPosts: 12,
      reportedPosts: 13,
      topScore: { id: "p-anna", title: "Anna's Archive", score: 29623 },
      excludedTop1Score: 2235,
    },
    {
      day: "2026-12-18",
      postCount: 0,
      commentCount: 0,
      coverage: "unobserved",
      lateCount: 0,
      postLateCount: 0,
      commentLateCount: 0,
      sumComments: null,
      sumScore: null,
      scoredPosts: 0,
      reportedPosts: 0,
      topScore: null,
    },
  ],
  flairs: [{ flair: "News", count: 5, days: { "2026-12-17": 5 } }],
  postingHeatmap: [{ dow: 4, hour: 14, count: 6, avgEngagement: 120.5 }],
  topAuthors: [{ handle: "bookworm", postCount: 3 }],
  commentHighlights: [],
  topPosts: [],
};

describe("chartModels", () => {
  it("preserves unobserved UTC days as null whitespace points and flags viral outliers", () => {
    expect(buildCalendarDays("2026-12-16T00:00:00Z", "2026-12-19T00:00:00Z")).toEqual([
      "2026-12-16",
      "2026-12-17",
      "2026-12-18",
    ]);
    expect(parseBucketTimeSec("2026-12-17")).toBe(1797465600);

    const tv = buildCommunityTvSeries(fixtureReport);
    expect(tv.posts).toHaveLength(3);
    expect(tv.posts[1]?.value).toBe(13);
    expect(tv.posts[1]?.isAnomaly).toBe(true);
    expect(tv.posts[1]?.markerText).toContain("93%");
    expect(tv.posts[2]?.value).toBeNull();
  });

  it("aligns both monitor windows across platforms without inventing samples or native comments", () => {
    const point = (day: number, platform: "reddit" | "x", postCount: number, sumComments: number | null) => ({
      bucketAt: `2026-12-${day}T00:00:00Z`, platform, postCount, sumComments,
    });
    const trend = {
      window: { from: "2026-12-17T08:00:00Z", to: "2026-12-20T08:00:00Z" },
      freshness: { mode: "live_snapshot" as const, asOf: "2026-12-20T08:00:00Z", stale: false },
      current: [point(17, "reddit", 0, null), point(18, "reddit", 7, 0), point(18, "x", 3, null), point(20, "x", 1, 4)],
      previous: [point(15, "reddit", 3, 9), point(15, "x", 2, 1), point(16, "reddit", 1, null)],
      communities: [],
    };
    const points = buildMonitorTvSeries(trend);
    expect(points.map((p) => [p.value, p.previousValue, p.volumeValue, p.isPartial])).toEqual([
      [0, null, null, true], [10, 5, 0, false], [null, 1, null, false], [1, null, 4, true],
    ]);
    expect(buildMonitorTvSeries(trend, "x")[1]).toMatchObject({value: 3, previousValue: 2, volumeValue: null});
  });

  it("decomposes single-day viral outlier vs remainder for recomputation", () => {
    const dayBreakdown = buildCommunityContributionSlices(fixtureReport, "2026-12-17");
    expect(dayBreakdown.total).toBe(31858);
    expect(dayBreakdown.previous).toBe(2400);
    expect(dayBreakdown.slices[0]?.value).toBe(29623);
    expect(dayBreakdown.slices[1]?.value).toBe(2235);

    const windowThreads = buildCommunityContributionSlices(fixtureReport, null);
    expect(windowThreads.total).toBe(148);
    expect(windowThreads.slices[0]?.value).toBe(50);
    expect(windowThreads.slices[1]?.value).toBe(58);
  });

  it("builds quantile buckets with graceful fallback when medianScore is omitted", () => {
    const q = buildCommunityQuantileBuckets(fixtureReport);
    expect(q).toHaveLength(2);
    expect(q[0]?.median).toBe(85);
    expect(q[1]?.median).toBeCloseTo(31858 / 12, 1);
    expect(q[1]?.outlierScore).toBe(29623);
  });

  it("builds analytics per-1000 intensity series and zero-centered diverging stance rows", () => {
    const built = buildAnalyticsTvSeries([
      {
        bucket: "2026-12-17",
        count: 24,
        previousCount: 12,
        per1000Posts: 8.5,
        eligibleUniversePosts: 2823,
        excludedTop1Score: 140,
        uniqueAuthors: 19,
        isAnomaly: true,
        topPost: { id: "p1", title: "Breakthrough release", score: 500 },
      },
    ]);
    expect(built.countSeries[0]?.value).toBe(24);
    expect(built.countSeries[0]?.secondaryValue).toBe(140);
    expect(built.intensitySeries[0]?.value).toBe(8.5);
    expect(built.countSeries[0]?.markerText).toContain("Breakthrough");

    const stance = buildDivergingStanceRows(
      [{ target: "Astra", counts: { support: 14, mixed: 5, oppose: 9 } }],
      [
        { label: "positive", count: 30 },
        { label: "neutral", count: 10 },
        { label: "negative", count: 15 },
      ],
    );
    expect(stance).toHaveLength(2);
    expect(stance[0]).toMatchObject({ key: "overall-sentiment", support: 30, mixed: 10, oppose: 15 });
    expect(stance[1]).toMatchObject({ target: "Astra", support: 14, mixed: 5, oppose: 9 });
  });
});
