import { Type, type Static } from "@sinclair/typebox";
import { DateTime, Id, Platform } from "./common";
import { Target } from "./collection";
import { KAIX_COMMENT_POST_CAP } from "./collection-budget";

export const MonitorKind = Type.Union([
  Type.Literal("keyword"),
  Type.Literal("author_list"),
  Type.Literal("community_bundle"),
]);

export const SocialPlatform = Type.Union([
  Type.Literal("reddit"),
  Type.Literal("x"),
]);

export const MonitorConfig = Type.Object({
  sourceId: Type.Optional(Id),
  bindingMode: Type.Optional(Type.Literal('bind_existing')),
  platforms: Type.Array(SocialPlatform, { minItems: 1, maxItems: 2, uniqueItems: true }),
  keywords: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 160 }), { maxItems: 10, uniqueItems: true })),
  competitorKeywords: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 160 }), { maxItems: 10, uniqueItems: true })),
  handles: Type.Optional(Type.Array(Type.Object({
    platform: SocialPlatform,
    handle: Type.String({ minLength: 1, maxLength: 64 }),
  }, { additionalProperties: false }), { maxItems: 60 })),
  subreddits: Type.Optional(Type.Array(Type.String({ minLength: 2, maxLength: 40 }), { maxItems: 30, uniqueItems: true })),
  redditKeywordScope: Type.Optional(Type.Literal("subreddits")),
  scheduleMode: Type.Optional(Type.Literal("per_source")),
  sort: Type.Optional(Type.Union([Type.Literal("top"), Type.Literal("hot"), Type.Literal("new")])),
  minLikes: Type.Optional(Type.Integer({ minimum: 0, maximum: 1000000 })),
  minComments: Type.Optional(Type.Integer({ minimum: 0, maximum: 100000 })),
  minCommentScore: Type.Optional(Type.Integer({ minimum: 0, maximum: 1000000 })),
  minCommentReplies: Type.Optional(Type.Integer({ minimum: 0, maximum: 100000 })),
  excludeReposts: Type.Optional(Type.Boolean()),
  language: Type.Optional(Type.String({ minLength: 2, maxLength: 8 })),
}, { additionalProperties: false });

export const MonitorCreateBody = Type.Object({
  kind: MonitorKind,
  name: Type.String({ minLength: 1, maxLength: 120 }),
  config: MonitorConfig,
  scheduleIntervalHours: Type.Optional(Type.Integer({ minimum: 1, maximum: 168 })),
  dailyItemBudget: Type.Optional(Type.Union([Type.Integer({ minimum: 20, maximum: 1000000 }), Type.Null()])),
  enabled: Type.Optional(Type.Boolean()),
  projectId: Type.Optional(Id),
}, { additionalProperties: false });

const FilterMode = Type.Union([Type.Literal("native"), Type.Literal("post_filter"), Type.Literal("unsupported")]);

export const MonitorPlanPreview = Type.Object({
  config: MonitorConfig,
  scheduleIntervalHours: Type.Integer(),
  dailyItemBudget: Type.Union([Type.Integer(), Type.Null()]),
  sources: Type.Array(Type.Object({
    role: Type.Union([Type.Literal("primary"), Type.Literal("competitor"), Type.Literal("bundle_member")]),
    targetLabel: Type.String(), platform: SocialPlatform, provider: Type.String(), target: Target,
    sampling: Type.Union([Type.Literal("recent_discovery"), Type.Literal("popular_sample")]),
    filters: Type.Object({ query: FilterMode, community: FilterMode, sort: FilterMode, timeRange: FilterMode, engagement: FilterMode,
      excludeReposts: FilterMode, language: FilterMode, requestedWindow: FilterMode }),
    scheduled: Type.Object({ pageSize: Type.Integer(), requests: Type.Integer(), systemResources: Type.Integer(),
      providerReady: Type.Boolean(), providerReadyAt: Type.Union([DateTime, Type.Null()]) }),
  })),
  estimatedDaily: Type.Object({ requests: Type.Number(), systemResources: Type.Number() }),
  blockers: Type.Array(Type.String()),
  notes: Type.Array(Type.String()),
});

// Bind the exact exploration source/target; labels and monitor kind are resolved server-side.
export const MonitorFromSourceBody = Type.Object({
  sourceId: Id,
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  scheduleIntervalHours: Type.Optional(Type.Integer({ minimum: 1, maximum: 168 })),
  dailyItemBudget: Type.Union([Type.Integer({ minimum: 20, maximum: 1000000 }), Type.Null()]),
  enabled: Type.Boolean(),
  projectId: Type.Optional(Id),
}, { additionalProperties: false });

// Explicit, MFA-protected lifetime USD ceiling for scheduled Kaix purchases.
export const MonitorScheduleAuthorizationBody = Type.Object({
  revision: Type.Integer({ minimum: 1 }),
  maximumUsd: Type.String({ pattern: '^(?:0|[1-9][0-9]{0,8})(?:\\.[0-9]{1,6})?$' }),
}, { additionalProperties: false });

export const MonitorSyncQuery = Type.Object({
  cursor: Type.Optional(Type.String({ maxLength: 128 })),
}, { additionalProperties: false });
export const MonitorSync = Type.Object({
  monitorId: Id,
  cursor: Type.String(),
  changed: Type.Boolean(),
  // Changes when evidence or its readable scope changes; job/analysis progress only changes cursor.
  dataVersion: Type.String(),
  enabled: Type.Boolean(),
  uncappedSchedule: Type.Optional(Type.Boolean()),
  scheduleAuthorization: Type.Union([Type.Object({
    maximumUsd: Type.String(), remainingUsd: Type.String(), expiresAt: Type.Union([DateTime, Type.Null()]),
  }), Type.Null()]),
  lastScheduledSuccessAt: Type.Union([DateTime, Type.Null()]),
  lastNewContentAt: Type.Union([DateTime, Type.Null()]),
  lastRevisionAt: Type.Union([DateTime, Type.Null()]),
  nextDueAt: Type.Union([DateTime, Type.Null()]),
  activeJobs: Type.Object({ queued: Type.Integer(), running: Type.Integer(), retrying: Type.Integer() }),
  latestScheduled: Type.Union([Type.Object({
    jobId: Id, status: Type.String(), finishedAt: Type.Union([DateTime, Type.Null()]),
    inserted: Type.Integer(), revised: Type.Integer(), error: Type.Union([Type.String(), Type.Null()]),
    listing: Type.Optional(Type.Object({ scanned: Type.Integer(), limit: Type.Integer() })),
  }), Type.Null()]),
  blockers: Type.Array(Type.Object({ code: Type.String(), message: Type.String(), sourceId: Type.Optional(Id) })),
  analysis: Type.Object({
    state: Type.Union([Type.Literal('not_requested'), Type.Literal('pending'), Type.Literal('ready'), Type.Literal('failed')]),
    updatedAt: Type.Union([DateTime, Type.Null()]), revision: Type.Union([Type.String(), Type.Null()]),
  }),
});
export type MonitorSyncDto = Static<typeof MonitorSync>;

export const MonitorPatchBody = Type.Object({
  revision: Type.Integer({ minimum: 1 }),
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  config: Type.Optional(MonitorConfig),
  scheduleIntervalHours: Type.Optional(Type.Integer({ minimum: 1, maximum: 168 })),
  dailyItemBudget: Type.Optional(Type.Union([Type.Integer({ minimum: 20, maximum: 1000000 }), Type.Null()])),
  enabled: Type.Optional(Type.Boolean()),
  projectId: Type.Optional(Type.Union([Id, Type.Null()])),
}, { additionalProperties: false });

export const IntelMonitor = Type.Object({
  id: Id,
  kind: MonitorKind,
  name: Type.String(),
  config: MonitorConfig,
  scheduleIntervalHours: Type.Integer(),
  dailyItemBudget: Type.Union([Type.Integer(), Type.Null()]),
  enabled: Type.Boolean(),
  projectId: Type.Optional(Type.Union([Id, Type.Null()])),
  pausedReason: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  lastDispatchedAt: Type.Optional(Type.Union([DateTime, Type.Null()])),
  nextDueAt: Type.Optional(Type.Union([DateTime, Type.Null()])),
  revision: Type.Integer(),
  sourceCount: Type.Integer({ minimum: 0 }),
  targetCount: Type.Integer({ minimum: 0 }),
  lastSuccessAt: Type.Union([DateTime, Type.Null()]),
  lastReadAt: Type.Optional(Type.Union([DateTime, Type.Null()])),
  lastReadDataVersion: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  unreadDelta: Type.Optional(Type.Object({
    insertedPosts: Type.Integer({ minimum: 0 }),
    revisedItems: Type.Integer({ minimum: 0 }),
    deltaPct: Type.Union([Type.Number(), Type.Null()]),
    sparkline: Type.Array(Type.Number()),
  })),
  createdAt: DateTime,
  updatedAt: DateTime,
});

export const MonitorReadBody = Type.Object({
  dataVersion: Type.Optional(Type.String({ maxLength: 128 })),
  readAt: Type.Optional(DateTime),
}, { additionalProperties: false });

export const MonitorCollectBody = Type.Object({
  lookbackHours: Type.Optional(Type.Integer({ minimum: 1, maximum: 720 })),
  limitPerSource: Type.Optional(Type.Integer({ minimum: 10, maximum: 10000 })),
  includeComments: Type.Optional(Type.Boolean()),
  maxCommentPosts: Type.Optional(Type.Integer({ minimum: 1, maximum: KAIX_COMMENT_POST_CAP })),
  maxCommentsPerPost: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
}, { additionalProperties: false });

export const MonitorEstimate = Type.Object({
  sourceCount: Type.Integer(), estimatedRequests: Type.Integer(), estimatedMaxItems: Type.Integer(),
  estimatedSystemResources: Type.Integer(), monitorDailyBudget: Type.Union([Type.Integer(), Type.Null()]), monitorResourcesToday: Type.Integer(),
  remainingMonitorDailyBudget: Type.Union([Type.Integer(), Type.Null()]), systemDailyCeiling: Type.Union([Type.Integer(), Type.Null()]), systemResourcesToday: Type.Integer(),
  remainingSystemDailyBudget: Type.Union([Type.Integer(), Type.Null()]), exceedsMonitorBudget: Type.Boolean(), exceedsSystemCeiling: Type.Boolean(),
  sources: Type.Array(Type.Object({ sourceId: Id, platform: Type.String(), provider: Type.String(), target: Target,
    requests: Type.Integer(), personalResources: Type.Integer(), systemResources: Type.Integer(), blockers: Type.Array(Type.String()),
    automaticEligible: Type.Boolean(), automaticBlockers: Type.Array(Type.String()) })),
  providers: Type.Array(Type.Object({ provider: Type.String(), enabled: Type.Boolean(), dailyRequests: Type.Integer(),
    dailyResources: Type.Union([Type.Integer(), Type.Null()]), requestsToday: Type.Integer(), resourcesToday: Type.Integer() })),
});

export const MonitorCollectResult = Type.Object({ monitorId: Id, jobIds: Type.Array(Id), estimatedMaxItems: Type.Integer() });

const MonitorWindowQuery = {
  days: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })),
  from: Type.Optional(DateTime),
  to: Type.Optional(DateTime),
};

export const MonitorOverviewQuery = Type.Object({
  ...MonitorWindowQuery,
  view: Type.Optional(Type.Literal("trend")),
  window: Type.Optional(Type.Union([Type.Literal('7d'),Type.Literal('30d'),Type.Literal('90d')])),
  bucket: Type.Optional(Type.Union([Type.Literal("6h"), Type.Literal("1d")])),
}, { additionalProperties: false });

const NullableNumber = Type.Union([Type.Number(), Type.Null()]);
const NullableString = Type.Union([Type.String(), Type.Null()]);
const SampleCount = Type.Integer({ minimum: 0 });
const MonitorTrendBucket = Type.Object({
  bucketAt: DateTime, platform: Platform, postCount: SampleCount, sumComments: NullableNumber,
});
export const MonitorTrend = Type.Object({
  window: Type.Object({ from: DateTime, to: DateTime }),
  freshness: Type.Object({
    mode: Type.Union([Type.Literal("precomputed"), Type.Literal("live_snapshot")]),
    asOf: DateTime, stale: Type.Boolean(),
  }),
  current: Type.Array(MonitorTrendBucket),
  previous: Type.Array(MonitorTrendBucket),
  communities: Type.Array(Type.Object({ subreddit: Type.String(), postCount: SampleCount })),
});
export type MonitorTrendDto = Static<typeof MonitorTrend>;

const MonitorPeriodValue = Type.Object({
  current: NullableNumber,
  previous: NullableNumber,
  delta: NullableNumber,
  deltaPct: NullableNumber,
  status: Type.Union([Type.Literal("up"), Type.Literal("down"), Type.Literal("flat"), Type.Literal("new"), Type.Literal("unknown")]),
});

export const MonitorOverview = Type.Object({
  monitor: IntelMonitor,
  freshness: Type.Object({
    mode: Type.Union([Type.Literal("live_snapshot"), Type.Literal("rollup_with_live_boundaries")]),
    asOf: DateTime,
  }),
  window: Type.Object({ from: DateTime, to: DateTime, previousFrom: DateTime, days: Type.Integer(),
    bucket: Type.Union([Type.Literal("6h"), Type.Literal("1d")]), timeBasis: Type.Literal("published_at_or_first_seen") }),
  kpis: Type.Object({
    posts: MonitorPeriodValue, comments: MonitorPeriodValue,
    newReplies: Type.Optional(MonitorPeriodValue),
    totalEngagement: MonitorPeriodValue, views: MonitorPeriodValue,
    avgEngagementRate: NullableNumber, engagementRateMethod: Type.Literal("mean_per_post_views_or_followers"),
    engagementRateSampleSize: SampleCount,
    discussionDepth: NullableNumber, discussionDepthSampleSize: SampleCount,
  }),
  timeline: Type.Array(Type.Object({
    bucketAt: DateTime, platform: Platform, postCount: SampleCount, commentCount: SampleCount,
    sumScore: NullableNumber, sumComments: NullableNumber, sumViews: NullableNumber, sumLikes: NullableNumber,
    scoreSampleSize: SampleCount, commentsSampleSize: SampleCount, viewsSampleSize: SampleCount, likesSampleSize: SampleCount,
    medianScore: Type.Optional(NullableNumber), p90Score: Type.Optional(NullableNumber),
    excludedTop1Score: Type.Optional(NullableNumber), uniqueAuthors: Type.Optional(SampleCount),
    repostCount: Type.Optional(SampleCount), previousPostCount: Type.Optional(SampleCount),
  })),
  shareOfVoice: Type.Array(Type.Object({ label: Type.String(), role: Type.String(), mentions: SampleCount,
    engagement: Type.Number(), volumeShare: Type.Number(), weightedShare: Type.Number() })),
  shareOfVoiceMethod: Type.Union([Type.Literal("upstream_query_discoveries"), Type.Literal("stored_text_match")]),
  shareOfVoiceNote: Type.String(),
  intentDistribution: Type.Array(Type.Object({ intent: Type.String(), count: SampleCount })),
  geoCitedDomains: Type.Array(Type.Object({ domain: Type.String(), count: SampleCount, totalEngagement: Type.Number() })),
  geoCitedDomainsMethod: Type.Literal("per_bucket_top_10_then_merge"),
  cooccurringTerms: Type.Array(Type.Object({ term: Type.String(), count: SampleCount })),
  cooccurringTermsMethod: Type.Object({ selection: Type.Literal("content_id"), sampleSize: SampleCount,
    sampleLimit: Type.Integer(), truncated: Type.Boolean() }),
  topAuthors: Type.Array(Type.Object({
    platform: Platform, handle: Type.String(), displayName: NullableString, avatarUrl: NullableString,
    bio: NullableString, location: NullableString, verified: Type.Boolean(), followersCount: NullableNumber,
    followingCount: NullableNumber, statusesCount: NullableNumber, postCount: SampleCount,
    avgEngagement: Type.Number(), avgComments: Type.Number(), totalLikesOrScore: Type.Number(), totalComments: Type.Number(),
    totalReposts: Type.Number(), totalBookmarks: Type.Number(), totalViews: Type.Number(),
    topCommunities: Type.Array(Type.String()), lastSeenAt: DateTime,
  })),
  communities: Type.Array(Type.Object({ subreddit: Type.String(), subscribers: NullableNumber, postCount: SampleCount,
    uniqueAuthors: SampleCount, avgScore: Type.Number(), avgComments: Type.Number(), avgDiscussionRatio: Type.Number(),
    p90Engagement: Type.Number(), totalScore: Type.Number(), totalComments: Type.Number(), latestPostAt: Type.Union([DateTime, Type.Null()]) })),
  coverage: Type.Object({
    model: Type.Literal("stored_sample"), sampleSize: SampleCount, previousSampleSize: SampleCount,
    previousWindowCoverage: Type.Union([Type.Literal("unknown"), Type.Literal("unobserved"), Type.Literal("observed_partial"), Type.Literal("complete")]),
    metricSamples: Type.Object({ score: SampleCount, comments: SampleCount, views: SampleCount, likes: SampleCount, engagement: SampleCount }),
    activeSources: SampleCount, totalSources: SampleCount, failedSources: SampleCount, lastSuccessAt: Type.Union([DateTime, Type.Null()]),
  }),
});

export const MonitorPostsQuery = Type.Object({
  sort: Type.Optional(Type.Union([
    Type.Literal("heat"), Type.Literal("score"), Type.Literal("comments"),
    Type.Literal("views"), Type.Literal("newest"),
  ])),
  platform: Type.Optional(Platform),
  intent: Type.Optional(Type.String({ maxLength: 32 })),
  community: Type.Optional(Type.String({ maxLength: 64 })),
  author: Type.Optional(Type.String({ maxLength: 64 })),
  domain: Type.Optional(Type.String({ maxLength: 120 })),
  ...MonitorWindowQuery,
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 2147483647 })),
}, { additionalProperties: false });

export const AuthorListQuery = Type.Object({
  platform: Type.Optional(SocialPlatform),
  monitorId: Type.Optional(Id),
  search: Type.Optional(Type.String({ maxLength: 64 })),
  sort: Type.Optional(Type.Union([Type.Literal("followers"), Type.Literal("engagement"), Type.Literal("posts")])),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
}, { additionalProperties: false });

export const AuthorProfileParams = Type.Object({
  platform: SocialPlatform,
  handle: Type.String({ minLength: 1, maxLength: 64 }),
}, { additionalProperties: false });

export const AuthorProfileQuery = Type.Object({
  days: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })),
  monitorId: Type.Optional(Id),
}, { additionalProperties: false });

export const CommunityListQuery = Type.Object({
  summary: Type.Optional(Type.Boolean()),
  from: Type.Optional(Type.String({ format: 'date-time' })),
  to: Type.Optional(Type.String({ format: 'date-time' })),
  timeBasis: Type.Optional(Type.Union([Type.Literal('published'), Type.Literal('published_at_or_first_seen')])),
  view: Type.Optional(Type.Union([Type.Literal('direct'),Type.Literal('historical')])),
  search: Type.Optional(Type.String({maxLength:80})),
  after: Type.Optional(Type.String({maxLength:80})),
  window: Type.Optional(Type.Union([Type.Literal('7d'),Type.Literal('30d'),Type.Literal('90d')])),
  monitorId: Type.Optional(Id),
  days: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })),
  sort: Type.Optional(Type.Union([Type.Literal("heat"), Type.Literal("posts"), Type.Literal("comments"), Type.Literal("rising"), Type.Literal("consistent"), Type.Literal("controversial")])),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
}, { additionalProperties: false });

export const CommunityParams = Type.Object({
  subreddit: Type.String({ minLength: 2, maxLength: 40 }),
}, { additionalProperties: false });

export const CommunityDeepDiveQuery = Type.Object({
  timeBasis: Type.Optional(Type.Union([Type.Literal('published'), Type.Literal('published_at_or_first_seen')])),
  evidenceKind: Type.Optional(Type.Union([Type.Literal('post'), Type.Literal('comment')])),
  evidenceQuery: Type.Optional(Type.String({maxLength:120})),
  evidenceSort: Type.Optional(Type.Union([Type.Literal('recent'),Type.Literal('score'),Type.Literal('comments')])),
  version: Type.Optional(Type.String({ pattern: '^[a-f0-9]{32}$' })),
  offset: Type.Optional(Type.Integer({minimum: 0, maximum: 2147483647})),
  day: Type.Optional(Type.String({format:'date'})),
  thread: Type.Optional(Id),
  flair: Type.Optional(Type.String({maxLength: 512})),
  utcDays: Type.Optional(Type.String({pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}(,[0-9]{4}-[0-9]{2}-[0-9]{2}){0,90}$'})),
  from: Type.Optional(DateTime),
  to: Type.Optional(DateTime),
  window: Type.Optional(Type.Union([Type.Literal('7d'),Type.Literal('30d'),Type.Literal('90d')])),
  days: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })),
  monitorId: Type.Optional(Id),
  excludeRootIds: Type.Optional(Type.String({ maxLength: 1200 })),
}, { additionalProperties: false });

export type IntelMonitorDto = Static<typeof IntelMonitor>;
export type MonitorConfigValue = Static<typeof MonitorConfig>;
export type MonitorKindValue = Static<typeof MonitorKind>;
