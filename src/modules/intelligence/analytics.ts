import type { Static } from "@sinclair/typebox";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { ContentPlatform } from "../../../packages/contracts/src/common";
import type {
  AuthorListQuery,
  AuthorProfileQuery,
  CommunityDeepDiveQuery,
  CommunityListQuery,
  MonitorOverviewQuery,
  MonitorPostsQuery,
} from "../../../packages/contracts/src/intelligence";
import { fail } from "../../shared/errors";
import { computePeriodDelta } from "../../shared/metrics";
import { transaction } from "../../storage/db";
import { contentVisibility, listSourcesByIds } from "../collection/index";
import {
  queryAuthorDirectory,
  queryCommunityBreakdowns,
  queryCommunityMatrix,
  queryMonitorPosts,
  queryScopedBucketStats,
  queryScopedTextSamples,
  type RawBucketStats,
} from "./queries";
import {
  computeEngagementRate,
  computeShareOfVoice,
  extractCooccurringTerms,
  mergeTopDomains,
} from "./metrics";
import { completedRollupBuckets } from "./rollups";
import { loadMonitor } from "./sql";

interface AggregatedTotals {
  postCount: number;
  commentCount: number;
  sumScore: number;
  sumComments: number;
  sumViews: number;
  sumLikes: number;
  sumReposts: number;
  sumBookmarks: number;
  scoreSampleSize: number;
  commentsSampleSize: number;
  viewsSampleSize: number;
  likesSampleSize: number;
  engagementSampleSize: number;
  avgEr: number | null;
  engagementRateSampleSize: number;
  intentCounts: Record<string, number>;
  topDomains: Array<{ domain: string; count: number; totalEngagement: number }>;
  topTerms: Array<{ term: string; count: number }>;
  timeline: Array<{
    bucketAt: string;
    platform: ContentPlatform;
    postCount: number;
    commentCount: number;
    uniqueAuthors: number;
    sumScore: number | null;
    sumComments: number | null;
    sumViews: number | null;
    sumLikes: number | null;
    scoreSampleSize: number;
    commentsSampleSize: number;
    viewsSampleSize: number;
    likesSampleSize: number;
    medianScore: number | null;
    p90Score: number | null;
    excludedTop1Score: number | null;
    repostCount: number;
  }>;
}

function summarizeBucketRows(rows: readonly RawBucketStats[]): AggregatedTotals {
  let postCount = 0, commentCount = 0, sumScore = 0, sumComments = 0, sumViews = 0, sumLikes = 0, sumReposts = 0, sumBookmarks = 0;
  let erWeighted = 0, erPosts = 0;
  let scoreSampleSize = 0, commentsSampleSize = 0, viewsSampleSize = 0, likesSampleSize = 0, engagementSampleSize = 0;
  const intents: Record<string, number> = {};
  const domainLists: Array<Array<{ domain: string; count: number; totalEngagement: number }>> = [];
  const timeline: AggregatedTotals["timeline"] = [];

  for (const r of rows) {
    postCount += r.postCount;
    commentCount += r.commentCount;
    sumScore += r.sumScore;
    sumComments += r.sumComments;
    sumViews += r.sumViews;
    sumLikes += r.sumLikes;
    sumReposts += r.sumReposts;
    sumBookmarks += r.sumBookmarks;
    scoreSampleSize += r.scoreSampleSize;
    commentsSampleSize += r.commentsSampleSize;
    viewsSampleSize += r.viewsSampleSize;
    likesSampleSize += r.likesSampleSize;
    engagementSampleSize += r.engagementSampleSize;
    if (r.avgEngagementRate != null) {
      erWeighted += r.avgEngagementRate * r.engagementRateSampleSize;
      erPosts += r.engagementRateSampleSize;
    }
    for (const [k, v] of Object.entries(r.intentCounts)) {
      intents[k] = (intents[k] ?? 0) + Number(v);
    }
    domainLists.push(r.topDomains);
    timeline.push({
      bucketAt: r.bucketAt,
      platform: r.platform,
      postCount: r.postCount,
      commentCount: r.commentCount,
      uniqueAuthors: r.uniqueAuthors,
      sumScore: r.scoreSampleSize ? r.sumScore : null,
      sumComments: r.commentsSampleSize ? r.sumComments : null,
      sumViews: r.viewsSampleSize ? r.sumViews : null,
      sumLikes: r.likesSampleSize ? r.sumLikes : null,
      scoreSampleSize: r.scoreSampleSize,
      commentsSampleSize: r.commentsSampleSize,
      viewsSampleSize: r.viewsSampleSize,
      likesSampleSize: r.likesSampleSize,
      medianScore: r.medianScore ?? null,
      p90Score: r.p90Score ?? null,
      excludedTop1Score: r.excludedTop1Score ?? null,
      repostCount: r.repostCount ?? 0,
    });
  }
  return {
    postCount, commentCount, sumScore, sumComments, sumViews, sumLikes, sumReposts, sumBookmarks,
    scoreSampleSize, commentsSampleSize, viewsSampleSize, likesSampleSize, engagementSampleSize,
    avgEr: erPosts > 0 ? Number((erWeighted / erPosts).toFixed(4)) : null,
    engagementRateSampleSize: erPosts,
    intentCounts: intents,
    topDomains: mergeTopDomains(domainLists, 12),
    topTerms: [],
    timeline,
  };
}

function sampledPeriod(current: number, sampleSize: number, previous: number | null, prevSampleSize: number) {
  return sampleSize > 0
    ? computePeriodDelta(current, previous !== null && prevSampleSize > 0 ? previous : null)
    : { current: null, previous: null, delta: null, deltaPct: null, status: "unknown" as const };
}

async function computeMonitorSoV(
  pool: Pool | PoolClient,
  actor: Actor,
  sourceIds: readonly string[],
  targets: ReadonlyArray<{ targetKind: string; targetValue: string }>,
  from: Date,
  to: Date,
  monitorId?: string,
) {
  const kwTargets = targets.filter((t) => t.targetKind === "keyword" || t.targetKind === "competitor_keyword");
  const seen = new Map<string, string>();
  for (const t of kwTargets) {
    if (!seen.has(t.targetValue)) seen.set(t.targetValue, t.targetKind === "competitor_keyword" ? "competitor" : "primary");
  }
  if (!seen.size) return [];
  const visibility = contentVisibility(actor);
  const sourcesByLabel = new Map<string, string[]>();
  if (monitorId) {
    const { rows } = await pool.query<{ target_label: string; collection_source_id: string }>(
      `SELECT target_label, collection_source_id FROM intel_monitor_source
       WHERE monitor_id=$1 AND collection_source_id=ANY($2::uuid[])`, [monitorId, sourceIds],
    );
    for (const row of rows) {
      const ids = sourcesByLabel.get(row.target_label) ?? [];
      ids.push(row.collection_source_id);
      sourcesByLabel.set(row.target_label, ids);
    }
  }
  const entries: Array<{ label: string; role: string; mentions: number; engagement: number }> = [];
  for (const [label, role] of [...seen.entries()].slice(0, monitorId ? 20 : 10)) {
    const stats = await queryScopedBucketStats(pool, {
      sourceIds: monitorId ? sourcesByLabel.get(label) ?? [] : sourceIds,
      allowedSourceIds: actor.allowedSourceIds,
      from,
      to,
      bucketSize: "1d",
      keywordFilter: monitorId ? undefined : label,
      visibility,
    });
    const mentions = stats.reduce((s, b) => s + b.postCount, 0);
    const engagement = stats.reduce((s, b) => s + b.sumScore + b.sumLikes + 2 * b.sumComments + 2 * b.sumReposts, 0);
    entries.push({ label, role, mentions, engagement });
  }
  return computeShareOfVoice(entries);
}

function resolveMonitorWindow(
  query: Pick<Static<typeof MonitorOverviewQuery>, "days" | "from" | "to">,
  now: Date,
  defaultDays: number,
) {
  const dayMs = 86_400_000;
  if (query.from === undefined && query.to === undefined) {
    const days = query.days ?? defaultDays;
    return { from: new Date(now.getTime() - days * dayMs), to: now, days, duration: days * dayMs };
  }
  if (query.from === undefined || query.to === undefined || query.days !== undefined) {
    fail(422, "Specify either days or both from and to");
  }
  const from = new Date(query.from);
  const to = new Date(query.to);
  const duration = to.getTime() - from.getTime();
  if (!Number.isFinite(duration) || duration <= 0 || duration > 90 * dayMs) {
    fail(422, "Expected from before to and a window no longer than 90 days");
  }
  return { from, to, days: Math.ceil(duration / dayMs), duration };
}

export async function getMonitorOverview(
  pool: Pool,
  actor: Actor,
  monitorId: string,
  query: Static<typeof MonitorOverviewQuery>,
) {
  return transaction(pool, async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    return getMonitorOverviewSnapshot(client, actor, monitorId, query);
  });
}

async function getMonitorOverviewSnapshot(
  client: PoolClient,
  actor: Actor,
  monitorId: string,
  query: Static<typeof MonitorOverviewQuery>,
) {
  const { rows: [clock] } = await client.query<{ as_of: Date }>("SELECT statement_timestamp() AS as_of");
  const { monitor, sourceIds, targets } = await loadMonitor(client, actor, monitorId);
  const { from, to, days, duration } = resolveMonitorWindow(query, clock.as_of, 14);
  const bucketSize = query.bucket ?? (days <= 3 ? "6h" : "1d");
  const prevFrom = new Date(from.getTime() - duration);

  const visibility = contentVisibility(actor);
  const completed = await completedRollupBuckets(client, actor, monitorId, from, to, bucketSize);
  let curBuckets: RawBucketStats[];
  if (completed) {
    const beginning = from < completed.from
      ? await queryScopedBucketStats(client, { sourceIds, allowedSourceIds: actor.allowedSourceIds, from, to: completed.from, bucketSize, visibility }) : [];
    const ending = completed.to < to
      ? await queryScopedBucketStats(client, { sourceIds, allowedSourceIds: actor.allowedSourceIds, from: completed.to, to, bucketSize, visibility }) : [];
    curBuckets = [...beginning, ...completed.buckets, ...ending];
  } else {
    curBuckets = await queryScopedBucketStats(client, { sourceIds, allowedSourceIds: actor.allowedSourceIds, from, to, bucketSize, visibility });
  }
  const prevBuckets = await queryScopedBucketStats(client, { sourceIds, allowedSourceIds: actor.allowedSourceIds, from: prevFrom, to: from, bucketSize, visibility });
  const sampleCandidates = await queryScopedTextSamples(client, sourceIds, from, to, 201, visibility);
  const samples = sampleCandidates.slice(0, 200);
  const sources = await listSourcesByIds(client, sourceIds);
  const sov = monitor.kind === "keyword" ? await computeMonitorSoV(client, actor, sourceIds, targets, from, to,
    monitor.config.redditKeywordScope === "subreddits" ? monitorId : undefined) : [];
  const topAuthors = await queryAuthorDirectory(client, actor, { sourceIds, from, to, sort: "engagement", limit: 10, visibility });
  const communityMatrix = monitor.kind === "community_bundle"
    ? await queryCommunityMatrix(client, actor, { sourceIds, from, to, limit: 20, visibility }) : [];

  const cur = summarizeBucketRows(curBuckets);
  const prev = summarizeBucketRows(prevBuckets);
  cur.topTerms = extractCooccurringTerms(samples, targets.map((target) => target.targetValue), 15);
  const prevObservedDays = new Set(
    prevBuckets.filter((b) => b.postCount + b.commentCount > 0).map((b) => b.bucketAt.slice(0, 10)),
  ).size;
  const previousWindowCoverage = prevObservedDays === 0
    ? ("unobserved" as const)
    : prevObservedDays >= Math.max(1, Math.floor(days * 0.8))
      ? ("complete" as const)
      : ("observed_partial" as const);
  const hasPrev = previousWindowCoverage !== "unobserved";
  const prevPostByAlignedSlot = new Map(
    prevBuckets.map((b) => [`${Date.parse(b.bucketAt)}:${b.platform}`, b.postCount]),
  );
  const enrichedTimeline = cur.timeline.map((t) => ({
    ...t,
    previousPostCount: prevPostByAlignedSlot.get(`${Date.parse(t.bucketAt) - duration}:${t.platform}`) ?? 0,
  }));
  const totalEngCur = cur.sumScore + cur.sumLikes + 2 * cur.sumComments + 2 * cur.sumReposts;
  const totalEngPrev = prev.sumScore + prev.sumLikes + 2 * prev.sumComments + 2 * prev.sumReposts;

  return {
    monitor,
    freshness: { mode: completed ? "rollup_with_live_boundaries" as const : "live_snapshot" as const,
      asOf: (completed?.asOf ?? clock.as_of).toISOString() },
    window: { from: from.toISOString(), to: to.toISOString(), previousFrom: prevFrom.toISOString(), days, bucket: bucketSize,
      timeBasis: "published_at_or_first_seen" as const },
    kpis: {
      posts: computePeriodDelta(cur.postCount, hasPrev ? prev.postCount : null),
      comments: sampledPeriod(cur.sumComments, cur.commentsSampleSize, hasPrev ? prev.sumComments : null, prev.commentsSampleSize),
      newReplies: computePeriodDelta(cur.commentCount, hasPrev ? prev.commentCount : null),
      totalEngagement: sampledPeriod(totalEngCur, cur.engagementSampleSize, hasPrev ? totalEngPrev : null, prev.engagementSampleSize),
      views: sampledPeriod(cur.sumViews, cur.viewsSampleSize, hasPrev ? prev.sumViews : null, prev.viewsSampleSize),
      avgEngagementRate: cur.avgEr,
      engagementRateMethod: "mean_per_post_views_or_followers" as const,
      engagementRateSampleSize: cur.engagementRateSampleSize,
      discussionDepth: cur.commentsSampleSize ? Number((cur.sumComments / cur.commentsSampleSize).toFixed(2)) : null,
      discussionDepthSampleSize: cur.commentsSampleSize,
    },
    timeline: enrichedTimeline,
    shareOfVoice: sov,
    shareOfVoiceMethod: monitor.config.redditKeywordScope === "subreddits" ? "upstream_query_discoveries" as const : "stored_text_match" as const,
    shareOfVoiceNote: monitor.config.redditKeywordScope === "subreddits"
      ? "Shares use query-attributed sample mentions; a post may appear under multiple queries and the sample is not platform-wide coverage."
      : "Shares use stored text matches within the monitored sample.",
    intentDistribution: Object.entries(cur.intentCounts).map(([intent, count]) => ({ intent, count })),
    geoCitedDomains: cur.topDomains,
    geoCitedDomainsMethod: "per_bucket_top_10_then_merge" as const,
    cooccurringTerms: cur.topTerms,
    cooccurringTermsMethod: { selection: "content_id" as const, sampleSize: samples.length, sampleLimit: 200,
      truncated: sampleCandidates.length > 200 },
    topAuthors,
    communities: communityMatrix,
    coverage: {
      model: "stored_sample" as const,
      sampleSize: cur.postCount,
      previousSampleSize: prev.postCount,
      previousWindowCoverage,
      metricSamples: { score: cur.scoreSampleSize, comments: cur.commentsSampleSize, views: cur.viewsSampleSize,
        likes: cur.likesSampleSize, engagement: cur.engagementSampleSize },
      activeSources: sources.filter((s) => s.state === "active").length,
      totalSources: sources.length,
      failedSources: sources.filter((s) => s.health.lastStatus === "failed").length,
      lastSuccessAt: monitor.lastSuccessAt,
    },
  };
}

export async function listMonitorPosts(
  pool: Pool,
  actor: Actor,
  monitorId: string,
  query: Static<typeof MonitorPostsQuery>,
) {
  const { sourceIds, monitor } = await loadMonitor(pool, actor, monitorId);
  const boundCommunity=monitor.config.bindingMode==='bind_existing'?monitor.config.subreddits?.[0]:undefined;
  if(boundCommunity&&query.community&&query.community.toLowerCase()!==boundCommunity)fail(422,'Community is outside the bound monitor');
  const { from, to } = resolveMonitorWindow(query, new Date(), 30);
  const limit = query.limit ?? 30;
  const offset = query.offset ?? 0;
  const result = await queryMonitorPosts(pool, actor, {
    sourceIds,
    from,
    to,
    platform: query.platform,
    intent: query.intent,
    community: boundCommunity ?? query.community,
    author: query.author,
    domain: query.domain,
    sort: query.sort ?? "heat",
    limit,
    offset,
    visibility: contentVisibility(actor),
  });
  return {
    totalCount: result.totalCount,
    nextOffset: offset + result.items.length < result.totalCount ? offset + result.items.length : null,
    items: result.items.map((item) => ({
      ...item,
      engagementRate: computeEngagementRate({
        score: item.metricScore, likes: item.metricLikes, comments: item.metricComments,
        reposts: item.metricReposts, bookmarks: item.metricBookmarks, views: item.metricViews, followers: item.authorFollowers,
      }),
    })),
  };
}

export async function listTrackedAuthors(pool: Pool, actor: Actor, query: Static<typeof AuthorListQuery>) {
  let sourceIds: string[] | undefined;
  if (query.monitorId) {
    sourceIds = (await loadMonitor(pool, actor, query.monitorId)).sourceIds;
  }
  const items = await queryAuthorDirectory(pool, actor, {
    platform: query.platform,
    sourceIds,
    search: query.search,
    sort: query.sort ?? "followers",
    limit: query.limit ?? 40,
    visibility: contentVisibility(actor),
  });
  return { items };
}

export async function getTrackedAuthorProfile(
  pool: Pool,
  actor: Actor,
  platform: "reddit" | "x",
  handle: string,
  query: Static<typeof AuthorProfileQuery> = {},
) {
  const days = query.days ?? 30;
  const sourceIds = query.monitorId ? (await loadMonitor(pool, actor, query.monitorId)).sourceIds : undefined;
  const visibility = contentVisibility(actor);
  const cleanHandle = handle.replace(/^(?:@|u\/)/i, "").toLowerCase();
  const [profile] = await queryAuthorDirectory(pool, actor, {
    platform,
    sourceIds,
    handle: cleanHandle,
    limit: 1,
    visibility,
  });
  if (!profile) fail(404, "Author profile not found");
  const to = new Date();
  const from = new Date(to.getTime() - days * 86_400_000);
  const [timeline, posts] = await Promise.all([
    queryScopedBucketStats(pool, {
      sourceIds,
      allowedSourceIds: actor.allowedSourceIds,
      from,
      to,
      bucketSize: "1d",
      authorFilter: cleanHandle,
      platform,
      visibility,
    }),
    queryMonitorPosts(pool, actor, {
      sourceIds,
      platform,
      author: cleanHandle,
      from,
      to,
      sort: "heat",
      limit: 30,
      offset: 0,
      visibility,
    }),
  ]);
  return {
    profile,
    er: computeEngagementRate({
      likes: profile.totalLikesOrScore,
      comments: profile.totalComments,
      reposts: profile.totalReposts,
      bookmarks: profile.totalBookmarks,
      views: profile.totalViews,
      followers: profile.followersCount,
    }),
    timeline,
    topPosts: posts.items,
  };
}

export async function listMonitoredCommunities(pool: Pool, actor: Actor, query: Static<typeof CommunityListQuery>) {
  let sourceIds: string[] | undefined;
  if (query.monitorId) {
    sourceIds = (await loadMonitor(pool, actor, query.monitorId)).sourceIds;
  }
  const to = new Date();
  const from = new Date(to.getTime() - (query.days ?? 14) * 86_400_000);
  const items = await queryCommunityMatrix(pool, actor, {
    sourceIds,
    from,
    to,
    sort: query.sort ?? "heat",
    limit: query.limit ?? 40,
    visibility: contentVisibility(actor),
  });
  return { items };
}

export async function getCommunityDeepDive(
  pool: Pool,
  actor: Actor,
  subreddit: string,
  query: Static<typeof CommunityDeepDiveQuery> = {},
) {
  const days = query.days ?? 14;
  const sourceIds = query.monitorId ? (await loadMonitor(pool, actor, query.monitorId)).sourceIds : undefined;
  const visibility = contentVisibility(actor);
  const cleanSub = subreddit.replace(/^r\//i, "").toLowerCase();
  const to = new Date();
  const from = new Date(to.getTime() - days * 86_400_000);
  const [matrix, breakdowns, posts, authors, trend] = await Promise.all([
    queryCommunityMatrix(pool, actor, { sourceIds, community: cleanSub, from, to, limit: 1, visibility }),
    queryCommunityBreakdowns(pool, actor, cleanSub, from, to, { sourceIds, visibility }),
    queryMonitorPosts(pool, actor, {
      sourceIds,
      platform: "reddit",
      community: cleanSub,
      from,
      to,
      sort: "heat",
      limit: 30,
      offset: 0,
      visibility,
    }),
    queryAuthorDirectory(pool, actor, { platform: "reddit", sourceIds, community: cleanSub, from, to, sort: "engagement", limit: 15, visibility }),
    queryScopedBucketStats(pool, {
      sourceIds,
      allowedSourceIds: actor.allowedSourceIds,
      from,
      to,
      bucketSize: "1d",
      subredditFilter: cleanSub,
      visibility,
    }),
  ]);
  const summary = matrix.find((m) => m.subreddit === cleanSub);
  if (!summary && posts.totalCount === 0) fail(404, "Subreddit sample not found");
  return {
    subreddit: cleanSub,
    summary: summary ?? {
      subreddit: cleanSub, subscribers: null, postCount: 0, uniqueAuthors: 0,
      avgScore: 0, avgComments: 0, avgDiscussionRatio: 0, p90Engagement: 0, totalScore: 0, totalComments: 0, latestPostAt: null,
    },
    trend,
    flairs: breakdowns.flairs,
    postingHeatmap: breakdowns.postingHeatmap,
    topAuthors: authors,
    topPosts: posts.items,
  };
}
