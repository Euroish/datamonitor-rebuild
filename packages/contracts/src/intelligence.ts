import { Type, type Static } from "@sinclair/typebox";
import { DateTime, Id, Platform } from "./common";
import { Target } from "./collection";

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
  excludeReposts: Type.Optional(Type.Boolean()),
  language: Type.Optional(Type.String({ minLength: 2, maxLength: 8 })),
}, { additionalProperties: false });

export const MonitorCreateBody = Type.Object({
  kind: MonitorKind,
  name: Type.String({ minLength: 1, maxLength: 120 }),
  config: MonitorConfig,
  scheduleIntervalHours: Type.Optional(Type.Integer({ minimum: 1, maximum: 168 })),
  dailyItemBudget: Type.Optional(Type.Integer({ minimum: 20, maximum: 20000 })),
  enabled: Type.Optional(Type.Boolean()),
  projectId: Type.Optional(Id),
}, { additionalProperties: false });

const FilterMode = Type.Union([Type.Literal("native"), Type.Literal("post_filter"), Type.Literal("unsupported")]);

export const MonitorPlanPreview = Type.Object({
  config: MonitorConfig,
  scheduleIntervalHours: Type.Integer(),
  dailyItemBudget: Type.Integer(),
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

export const MonitorPatchBody = Type.Object({
  revision: Type.Integer({ minimum: 1 }),
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  config: Type.Optional(MonitorConfig),
  scheduleIntervalHours: Type.Optional(Type.Integer({ minimum: 1, maximum: 168 })),
  dailyItemBudget: Type.Optional(Type.Integer({ minimum: 20, maximum: 20000 })),
  enabled: Type.Optional(Type.Boolean()),
  projectId: Type.Optional(Type.Union([Id, Type.Null()])),
}, { additionalProperties: false });

export const IntelMonitor = Type.Object({
  id: Id,
  kind: MonitorKind,
  name: Type.String(),
  config: MonitorConfig,
  scheduleIntervalHours: Type.Integer(),
  dailyItemBudget: Type.Integer(),
  enabled: Type.Boolean(),
  projectId: Type.Optional(Type.Union([Id, Type.Null()])),
  pausedReason: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  lastDispatchedAt: Type.Optional(Type.Union([DateTime, Type.Null()])),
  nextDueAt: Type.Optional(Type.Union([DateTime, Type.Null()])),
  revision: Type.Integer(),
  sourceCount: Type.Integer({ minimum: 0 }),
  targetCount: Type.Integer({ minimum: 0 }),
  lastSuccessAt: Type.Union([DateTime, Type.Null()]),
  createdAt: DateTime,
  updatedAt: DateTime,
});

export const MonitorCollectBody = Type.Object({
  lookbackHours: Type.Optional(Type.Integer({ minimum: 1, maximum: 720 })),
  limitPerSource: Type.Optional(Type.Integer({ minimum: 10, maximum: 200 })),
  includeComments: Type.Optional(Type.Boolean()),
  maxCommentsPerPost: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
}, { additionalProperties: false });

export const MonitorEstimate = Type.Object({
  sourceCount: Type.Integer(), estimatedRequests: Type.Integer(), estimatedMaxItems: Type.Integer(),
  estimatedSystemResources: Type.Integer(), monitorDailyBudget: Type.Integer(), monitorResourcesToday: Type.Integer(),
  remainingMonitorDailyBudget: Type.Integer(), systemDailyCeiling: Type.Integer(), systemResourcesToday: Type.Integer(),
  remainingSystemDailyBudget: Type.Integer(), exceedsMonitorBudget: Type.Boolean(), exceedsSystemCeiling: Type.Boolean(),
  sources: Type.Array(Type.Object({ sourceId: Id, platform: Type.String(), provider: Type.String(), target: Target,
    requests: Type.Integer(), personalResources: Type.Integer(), systemResources: Type.Integer(), blockers: Type.Array(Type.String()) })),
  providers: Type.Array(Type.Object({ provider: Type.String(), enabled: Type.Boolean(), dailyRequests: Type.Integer(),
    dailyResources: Type.Integer(), requestsToday: Type.Integer(), resourcesToday: Type.Integer() })),
});

export const MonitorCollectResult = Type.Object({ monitorId: Id, jobIds: Type.Array(Id), estimatedMaxItems: Type.Integer() });

export const MonitorOverviewQuery = Type.Object({
  days: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })),
  bucket: Type.Optional(Type.Union([Type.Literal("6h"), Type.Literal("1d")])),
}, { additionalProperties: false });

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
  days: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 2000 })),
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
  monitorId: Type.Optional(Id),
  days: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })),
  sort: Type.Optional(Type.Union([Type.Literal("heat"), Type.Literal("posts"), Type.Literal("comments")])),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
}, { additionalProperties: false });

export const CommunityParams = Type.Object({
  subreddit: Type.String({ minLength: 2, maxLength: 40 }),
}, { additionalProperties: false });

export const CommunityDeepDiveQuery = Type.Object({
  days: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })),
  monitorId: Type.Optional(Id),
}, { additionalProperties: false });

export type IntelMonitorDto = Static<typeof IntelMonitor>;
export type MonitorConfigValue = Static<typeof MonitorConfig>;
export type MonitorKindValue = Static<typeof MonitorKind>;
