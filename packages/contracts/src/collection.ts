import { Type, type Static } from "@sinclair/typebox";
import {
  type ContentPlatform, DateTime, Id, Kind, NullableText, Platform,
  type PublicContentKind, SourceGroup, SourceGroupPattern, SourceLocale, SourceTier, ParamsId, strictMerge,
} from "./common";
import { ResearchId } from "./analytics-scope";
import { ContentItem } from "./content";
import { KAIX_COMMENT_POST_CAP, KAIX_MAX_POSTS } from "./collection-budget";

const jobIdPattern = "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
export const RecentJobsQuery = Type.Object(
  {
    groupResearch: Type.Optional(Type.Boolean()),
    researchId: Type.Optional(ResearchId),
    purpose: Type.Optional(
      Type.Union([Type.Literal("collect"), Type.Literal("scheduled"), Type.Literal("research")]),
    ),
    status: Type.Optional(Type.String({ maxLength: 32 })),
    sourceId: Type.Optional(Type.String({ format: "uuid" })),
    projectId: Type.Optional(Type.String({ format: "uuid" })),
    jobId: Type.Optional(ParamsId.properties.id),
    mine: Type.Optional(Type.Boolean()),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 2147483647 })),
  },
  { additionalProperties: false },
);

export const ResearchRunSummary = Type.Object(
  {
    id: Type.String(),
    sourceId: Type.String(),
    sourceLabel: Type.String(),
    platform: Type.String(),
    purpose: Type.String(),
    status: Type.String(),
    phase: Type.Union([Type.String(), Type.Null()]),
    paused: Type.Boolean(),
    recordsProcessed: Type.Integer(),
    recordsInserted: Type.Integer(),
    batchId: Type.Union([Type.String(), Type.Null()]),
    uniqueItems: Type.Union([Type.Integer(), Type.Null()]),
    from: Type.Union([Type.String(), Type.Null()]),
    to: Type.Union([Type.String(), Type.Null()]),
    createdAt: Type.String(),
    finishedAt: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
);
export type ResearchRunSummary = Static<typeof ResearchRunSummary>;

export const ResearchJobGroup = Type.Object(
  {
    researchId: Type.Union([Type.String(), Type.Null()]),
    researchKeyword: Type.Union([Type.String(), Type.Null()]),
    publishedFrom: Type.Union([Type.String(), Type.Null()]),
    publishedTo: Type.Union([Type.String(), Type.Null()]),
    researchJobCount: Type.Integer(),
    researchPlatforms: Type.Array(Type.String()),
    researchBatchIds: Type.Optional(Type.Array(Type.String())),
    researchSourceIds: Type.Optional(Type.Array(Type.String())),
    researchTotalItems: Type.Optional(Type.Integer()),
    researchActiveCount: Type.Optional(Type.Integer()),
    researchRuns: Type.Optional(Type.Array(ResearchRunSummary)),
  },
  { additionalProperties: false },
);
export type ResearchJobGroup = Static<typeof ResearchJobGroup>;

export const JobStatusQuery = Type.Object({
  ids: Type.String({ maxLength: 3699, pattern: `^${jobIdPattern}(?:,${jobIdPattern}){0,99}$` }),
}, { additionalProperties: false });

export const SourceCoverageQuery = Type.Object({
  ids: Type.String({ maxLength: 739, pattern: `^${jobIdPattern}(?:,${jobIdPattern}){0,19}$` }),
  days: Type.Union([Type.Literal("7"), Type.Literal("30"), Type.Literal("90")]),
  basis: Type.Optional(Type.Union([Type.Literal("fetched"), Type.Literal("published")])),
}, { additionalProperties: false });

export type CollectionStage = {
  run: number; stage: "posts" | "comments" | "fanout"; target: number;
  rawScanned: number; filteredOutOfWindow: number; filteredByCondition: number;
  repeatedRoots: number; duplicatesSkipped: number; overflowCount: number;
  accepted: number; inserted: number; updated: number; unchanged: number; insertedEligibleText: number;
  observedFrom: string | null; observedTo: string | null; stopReason: string;
};

export type CollectionReceipt = {
  stages: CollectionStage[] | null; insertedEligibleText: number | null;
  costPerInsertedEligibleText: { unit: string; amount: string } | null;
  costStatus: "unavailable" | "pending" | "in_progress" | "no_new_text" | "legacy" | "settled";
  coverageGaps: string[]; remainingThreads: number; completedGroups: number | null;
  paused: boolean; canPause: boolean;
  resumeAction: "resume" | "reconcile" | "continue_run" | "confirm_next_group" | "wait" | null;
};

export type CollectionQuote = {
  researchId?: string | null;
  quoteId?: string; expiresAt?: string;
  limits: { personalResources: number | null; personalRequests: number | null;
    channelResources?: number | null; channelRequests?: number | null;
    accountRemaining?: string; pendingReserved?: string; unit?: string };
  blockersByStage: { stage: "personal" | "channel" | "account" | "source"; code: string;
    nextAction: "use_stock" | "resize" | "reconcile" | "wait" | "contact_owner"; retryAt: string | null }[];
  alternatives: { limit: number; includeComments: boolean; maxCommentPosts?: number; maxCommentsPerPost?: number;
    requests: number; personalResources: number; maximum: string; unit: string }[];
};

export type SourceCoverage = {
  from: string;
  to: string;
  daily: { sourceId: string; day: string; posts: number; comments: number; articles: number }[];
  progress: {
    sourceId: string; lane: "scheduled" | "discovery" | "comments" | "metrics";
    jobId: string; status: string; stopReason: string | null; provider: string;
    createdAt: string; lastSuccessAt: string | null; lastInsertedAt: string | null;
    committedAt: string | null; zeroNewRuns: number; nextFrom: string | null;
    inserted: number; updated: number; unchanged: number; duplicatesSkipped: number | null;
    coverage: string; pendingReconciliation: boolean; repeatedSample: boolean; nextCheckAt: string | null;
  }[];
  scheduled: { sourceId: string; status: string; nextAttempt: string | null;
    finishedAt: string | null; inserted: number }[];
};

const selectorPart = "(?:[a-zA-Z][\\w-]*|\\*|[.#][a-zA-Z_-][\\w-]*)(?:[.#][a-zA-Z_-][\\w-]*)*";
const ListSelector = Type.String({ maxLength: 160, pattern: `^${selectorPart}(?:(?: +| *> *)${selectorPart}){0,7}$` });
const ListPath = Type.String({ maxLength: 160, pattern: "^[a-zA-Z0-9_-]+(?:\\.[a-zA-Z0-9_-]+){0,7}$" });
const feedList = (format: "web_list" | "json_list", field: typeof ListSelector) => Type.Object({
  format: Type.Literal(format),
  items: format === "json_list" ? Type.Union([field, Type.Literal("$")]) : field,
  link: field,
  title: field,
  summary: Type.Optional(field),
  publishedAt: Type.Optional(field),
  author: Type.Optional(field),
}, { additionalProperties: false });

export const TargetSort = Type.Union([
  Type.Literal("new"),
  Type.Literal("top"),
  Type.Literal("hot"),
  Type.Literal("relevance"),
]);

export const TargetTimeRange = Type.Union([
  Type.Literal("hour"),
  Type.Literal("day"),
  Type.Literal("week"),
  Type.Literal("month"),
  Type.Literal("year"),
  Type.Literal("all"),
]);

const optionalQueryHints = {
  sort: Type.Optional(TargetSort),
  timeRange: Type.Optional(TargetTimeRange),
  minLikes: Type.Optional(Type.Integer({ minimum: 0, maximum: 1000000 })),
  minComments: Type.Optional(Type.Integer({ minimum: 0, maximum: 100000 })),
  minCommentScore: Type.Optional(Type.Integer({ minimum: 0, maximum: 1000000 })),
  minCommentReplies: Type.Optional(Type.Integer({ minimum: 0, maximum: 100000 })),
  excludeReposts: Type.Optional(Type.Boolean()),
  language: Type.Optional(Type.String({ minLength: 2, maxLength: 8 })),
};

export const Target = Type.Union([
  Type.Object({
    type: Type.Literal("search"),
    query: Type.String({ minLength: 1, maxLength: 512 }),
    ...optionalQueryHints,
  }, { additionalProperties: false }),
  Type.Object({
    type: Type.Literal("community"),
    community: Type.String({ minLength: 1, maxLength: 100 }),
    query: Type.Optional(Type.String({ maxLength: 200 })),
    ...optionalQueryHints,
  }, { additionalProperties: false }),
  Type.Object({
    type: Type.Literal("account"),
    account: Type.String({ minLength: 1, maxLength: 253 }),
    minCommentScore: optionalQueryHints.minCommentScore,
    minCommentReplies: optionalQueryHints.minCommentReplies,
    accounts: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { minItems: 1, maxItems: 20, uniqueItems: true })),
    query: Type.Optional(Type.String({ maxLength: 200 })),
    sort: Type.Optional(TargetSort),
    excludeReposts: Type.Optional(Type.Boolean()),
  }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("post"), postId: Type.String({ minLength: 1, maxLength: 100 }), minCommentScore: optionalQueryHints.minCommentScore, minCommentReplies: optionalQueryHints.minCommentReplies, query: Type.Optional(Type.String({ maxLength: 200 })) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("feed"), url: Type.String({ format: "uri", maxLength: 2000 }), list: Type.Optional(Type.Union([feedList("web_list", ListSelector), feedList("json_list", ListPath)])) }, { additionalProperties: false }),
]);

export const FeedLane = Type.Union([
  Type.Literal("discussion"),
  Type.Literal("release"),
  Type.Literal("monitor_only"),
  Type.Literal("news"),
]);

export const ReaderPolicy = Type.Union(['primary','updates','catalog','links','media'].map(value=>Type.Literal(value)));
export const FallbackProvider = Type.Union([Type.Literal("scrapebadger"), Type.Literal("red_crawler")]);
export const SourceOwner = Type.Union([Type.String({ pattern: "^[a-z0-9][a-z0-9_-]{0,79}$" }), Type.Null()]);
export const SourceTags = Type.Array(
  Type.String({ minLength: 1, maxLength: 40, pattern: "^[a-z0-9][a-z0-9_-]{0,39}$" }),
  { maxItems: 20, uniqueItems: true },
);

export const SourceFetchPolicy = Type.Object({
  maxItems: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  timeoutMs: Type.Optional(Type.Integer({ minimum: 3000, maximum: 15000 })),
  stripTrackingParams: Type.Optional(Type.Boolean()),
  excludeTitlePatterns: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { maxItems: 10 })),
}, { additionalProperties: false });

export const SourceHealth = Type.Object({
  consecutiveFailures: Type.Optional(Type.Integer({ minimum: 0 })),
  lastError: Type.Optional(NullableText),
  lastStatus: Type.Optional(NullableText),
  lastDurationMs: Type.Optional(Type.Number({ minimum: 0 })),
  lastTruncated: Type.Optional(Type.Boolean()),
  lastNotModified: Type.Optional(Type.Boolean()),
  lastFetchedCount: Type.Optional(Type.Integer({ minimum: 0 })),
  lastInsertedCount: Type.Optional(Type.Integer({ minimum: 0 })),
  totalRuns: Type.Optional(Type.Integer({ minimum: 0 })),
  truncatedRuns: Type.Optional(Type.Integer({ minimum: 0 })),
  notModifiedRuns: Type.Optional(Type.Integer({ minimum: 0 })),
}, { additionalProperties: true });

export const SourceSchedule = Type.Object({
  enabled: Type.Boolean(),
  cadenceSeconds: Type.Optional(Type.Integer({ minimum: 120, maximum: 604800 })),
  intervalSeconds: Type.Optional(Type.Integer({ minimum: 60, maximum: 86400 })),
  overlapSeconds: Type.Optional(Type.Integer({ minimum: 0, maximum: 3600 })),
  initialLookbackHours: Type.Optional(Type.Integer({ minimum: 1, maximum: 48 })),
  maxCatchupHours: Type.Optional(Type.Integer({ minimum: 1, maximum: 48 })),
  pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  maxPages: Type.Optional(Type.Integer({ minimum: 1, maximum: 25 })),
}, { additionalProperties: false });

export const SourceInput = Type.Object(
  {
    platform: Platform,
    primaryProvider: Type.Union([
      Type.Literal("kaix"), Type.Literal("red_crawler"),
      Type.Literal("twitterapis"), Type.Literal("scrapebadger"), Type.Literal("newsnow"),
      Type.Literal("feed"), Type.Literal("external_ingest"),
    ]),
    fallbackProvider: Type.Optional(FallbackProvider),
    schedule: Type.Optional(SourceSchedule),
    tier: Type.Optional(SourceTier),
    ownerEntityId: Type.Optional(SourceOwner),
    sourceGroup: Type.Optional(SourceGroup),
    tags: Type.Optional(SourceTags),
    locale: Type.Optional(SourceLocale),
    fetchPolicy: Type.Optional(SourceFetchPolicy),
    feedLane: Type.Optional(FeedLane),
    readerPolicy: Type.Optional(ReaderPolicy),
    qualityGrade: Type.Optional(NullableText),
    label: Type.String({ minLength: 1, maxLength: 100 }),
    target: Target,
    contentKind: Kind,
    deliveryMode: Type.Union([Type.Literal("pull"), Type.Literal("push")]),
  },
  { additionalProperties: false },
);

export const SourceImportInput = Type.Union([
  Type.Object({ format: Type.Literal("json"), sources: Type.Array(SourceInput, { minItems: 1, maxItems: 200 }) }, { additionalProperties: false }),
  Type.Object({
    format: Type.Literal("opml"),
    opml: Type.String({ minLength: 10, maxLength: 524288 }),
    defaults: Type.Optional(Type.Object({
      sourceGroup: Type.Optional(SourceGroup), tier: Type.Optional(SourceTier),
      locale: Type.Optional(SourceLocale), schedule: Type.Optional(SourceSchedule), fetchPolicy: Type.Optional(SourceFetchPolicy),
    }, { additionalProperties: false })),
  }, { additionalProperties: false }),
]);

export const SourceListQuery = Type.Object({
  sourceGroup: Type.Optional(Type.String({ pattern: SourceGroupPattern })),
  tier: Type.Optional(SourceTier),
  state: Type.Optional(Type.Union([Type.Literal("active"), Type.Literal("paused"), Type.Literal("archived")])),
  feedLane: Type.Optional(FeedLane),
  qualityGrade: Type.Optional(NullableText),
  truncatedOnly: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });

export const SourceBatchUpdateBody = Type.Object({
  ids: Type.Array(Id, { minItems: 1, maxItems: 100, uniqueItems: true }),
  feedLane: Type.Optional(FeedLane),
  qualityGrade: Type.Optional(NullableText),
  state: Type.Optional(Type.Union([Type.Literal("active"), Type.Literal("paused"), Type.Literal("archived")])),
  tier: Type.Optional(SourceTier),
}, { additionalProperties: false });

export const SourcePreview = Type.Object({
  mode: Type.Union([Type.Literal("fetched"), Type.Literal("validated")]),
  target: Target,
  providerEnabled: Type.Boolean(),
  items: Type.Array(Type.Object({
    url: NullableText, title: NullableText, publishedAt: Type.Union([DateTime, Type.Null()]), summary: NullableText,
  })),
  feeds: Type.Array(Type.String()),
});

export const PublicSourceSummary = Type.Object({
  id: Id, label: Type.String(), platform: Platform, sourceGroup: SourceGroup, tier: SourceTier,
  locale: SourceLocale, state: Type.String(), feedLane: Type.Optional(FeedLane),
  lastSuccessAt: Type.Union([DateTime, Type.Null()]),
  count48h: Type.Integer({ minimum: 0 }),
}, { additionalProperties: false });

export const PublicSourceDirectory = Type.Object({
  sources: Type.Array(PublicSourceSummary),
  groupCounts: Type.Record(Type.String(), Type.Integer({ minimum: 0 })),
}, { additionalProperties: false });

export const Source = strictMerge([
  Type.Omit(SourceInput, [
    "primaryProvider", "fallbackProvider", "tier", "ownerEntityId",
    "sourceGroup", "tags", "locale", "fetchPolicy",
  ]),
  Type.Object({
    id: Id,
    state: Type.Union([
      Type.Literal("active"),
      Type.Literal("paused"),
      Type.Literal("archived"),
    ]),
    createdAt: DateTime,
    updatedAt: DateTime,
    primaryProvider: Type.String({ minLength: 1, maxLength: 64 }),
    fallbackProvider: NullableText,
    tier: SourceTier,
    ownerEntityId: SourceOwner,
    sourceGroup: SourceGroup,
    tags: SourceTags,
    locale: SourceLocale,
    fetchPolicy: SourceFetchPolicy,
    health: SourceHealth,
    hasHttpCache: Type.Optional(Type.Boolean()),
    revision: Type.Integer(),
    nextDueAt: Type.Optional(Type.Union([DateTime, Type.Null()])),
    lastCheckedAt: Type.Optional(Type.Union([DateTime, Type.Null()])),
    lastSuccessAt: Type.Optional(Type.Union([DateTime, Type.Null()])),
    automation: Type.Optional(Type.Object({
      status: Type.Union([Type.Literal("paused"), Type.Literal("blocked"), Type.Literal("offline"),
        Type.Literal("provider_disabled"), Type.Literal("manual_only"), Type.Literal("excluded"),
        Type.Literal("pending"), Type.Literal("overdue"), Type.Literal("scheduled")]),
      lastSuccessAt: Type.Union([DateTime, Type.Null()]),
      lastNonemptyAt: Type.Union([DateTime, Type.Null()]),
    })),
    automaticCollectionBlocked: Type.Optional(Type.Boolean()),
    usageDomain: Type.Optional(Type.Union([Type.Literal("research"), Type.Literal("feed")])),
    coverage: Type.Union([Type.Literal("unknown"), Type.Literal("partial")]),
  }),
]);

export const CredentialProvider = Type.Union([
  Type.Literal("apify"), Type.Literal("kaix"), Type.Literal("red_crawler"),
  Type.Literal("twitterapis"), Type.Literal("scrapebadger"),
]);

export const PlanPolicyInput = Type.Object(
  {
    manualCollectEnabled: Type.Boolean(),
    maxProjects: Type.Optional(Type.Integer({minimum:1,maximum:100})),
    maxLookbackDays: Type.Optional(Type.Integer({minimum:1,maximum:365})),
    allowProviderChoice: Type.Optional(Type.Boolean()),
    exportEnabled: Type.Optional(Type.Boolean()),
    allowAutoSchedule: Type.Optional(Type.Boolean()),
    maxScheduledTasks: Type.Optional(Type.Integer({ minimum: 0, maximum: 100 })),
    minScheduleIntervalHours: Type.Optional(Type.Integer({ minimum: 1, maximum: 168 })),
    allowedProviders: Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 20, uniqueItems: true }),
    allowedSourceIds: Type.Union([Type.Array(Id, { maxItems: 1000, uniqueItems: true }), Type.Null()]),
    dailyRequests: Type.Union([Type.Integer({ minimum: 0, maximum: 100000 }), Type.Null()]),
    dailyResources: Type.Union([Type.Integer({ minimum: 0, maximum: 10000000 }), Type.Null()]),
    maxBatchLimit: Type.Integer({ minimum: 1, maximum: 10000 }),
    maxCommentsPerPost: Type.Integer({ minimum: 0, maximum: 500 }),
    revision: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);

export const UserQuotaOverrideInput = Type.Object(
  {
    ...Type.Partial(Type.Pick(PlanPolicyInput, [
      "maxCommentsPerPost", "maxProjects", "maxLookbackDays", "allowProviderChoice", "exportEnabled",
      "allowAutoSchedule", "maxScheduledTasks", "minScheduleIntervalHours",
    ])).properties,
    manualCollectEnabled: Type.Optional(Type.Union([Type.Boolean(), Type.Null()])),
    allowedProviders: Type.Optional(Type.Union([Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 20, uniqueItems: true }), Type.Null()])),
    allowedSourceIds: Type.Optional(Type.Union([Type.Array(Id, { maxItems: 1000, uniqueItems: true }), Type.Null()])),
    dailyRequests: Type.Optional(Type.Union([Type.Integer({ minimum: 0, maximum: 100000 }), Type.Null()])),
    dailyResources: Type.Optional(Type.Union([Type.Integer({ minimum: 0, maximum: 10000000 }), Type.Null()])),
    maxBatchLimit: Type.Optional(Type.Union([Type.Integer({ minimum: 1, maximum: 10000 }), Type.Null()])),
  },
  { additionalProperties: false },
);

export type UserQuotaOverride = Static<typeof UserQuotaOverrideInput>;

interface EffectivePolicy {
  planTier: "free" | "pro";
  manualCollectEnabled: boolean;
  allowedProviders: string[];
  allowedSourceIds: string[] | null;
  dailyRequests: number | null;
  dailyResources: number | null;
  maxBatchLimit: number;
  maxCommentsPerPost: number;
  maxProjects: number;
  maxLookbackDays: number;
  allowProviderChoice: boolean;
  exportEnabled: boolean;
  allowAutoSchedule: boolean;
  maxScheduledTasks: number;
  minScheduleIntervalHours: number;
  hasOverride: boolean;
}

export interface PersonalQuotaSummary {
  scope: "personal";
  bypassPlanLimits: boolean;
  resetsAtUtc: string;
  effectivePolicy: EffectivePolicy;
  myUsage: {
    requestsReserved: number;
    requestsExecuted: number;
    resourcesReserved: number;
  };
}

export const QueryHints = Type.Object({
  ...optionalQueryHints,
  replaceEngagementFilters: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
export type QueryHintsValue = Static<typeof QueryHints>;

export const ProviderCredentialInput = Type.Object(
  { apiKey: Type.String({ minLength: 8, maxLength: 512 }), revision: Type.Optional(Type.Integer({ minimum: 1 })) },
  { additionalProperties: false },
);

export const ProviderCredentialTestInput = Type.Object(
  { confirmPaidProbe: Type.Optional(Type.Boolean()) },
  { additionalProperties: false },
);

export const Ingest = Type.Object(
  { items: Type.Array(strictMerge([Type.Omit(ContentItem, ["id"]), Type.Object({ id: Type.Optional(Id) })]), { minItems: 1, maxItems: 100 }) },
  { additionalProperties: false },
);

export const Collect = Type.Object(
  {
    from: DateTime,
    to: DateTime,
    limit: Type.Integer({ minimum: 1, maximum: KAIX_MAX_POSTS }),
    includeComments: Type.Optional(Type.Boolean()),
    maxCommentPosts: Type.Optional(Type.Integer({ minimum: 1, maximum: KAIX_COMMENT_POST_CAP })),
    useFallback: Type.Optional(Type.Boolean()),
    maxCommentsPerPost: Type.Optional(
      Type.Integer({ minimum: 1, maximum: 500 }),
    ),
    projectId: Type.Optional(Id),
    queryHints: Type.Optional(QueryHints),
  },
  { additionalProperties: false },
);

export const Refresh = Type.Object({
  contentIds: Type.Array(Id, { minItems: 1, maxItems: 20, uniqueItems: true }),
}, { additionalProperties: false });

export const Hydrate = Type.Object({
  contentIds: Type.Array(Id, { minItems: 1, maxItems: 30, uniqueItems: true }),
  maxCommentsPerPost: Type.Integer({ minimum: 1, maximum: 500 }),
}, { additionalProperties: false });

export type SourceTarget = Static<typeof Target>;
export type CollectionSource = Static<typeof Source>;

export interface MetricDefinition {
  key: string; label: string; unit: "count" | "ratio" | "rank"; cumulative: boolean;
  signed: boolean; contentKinds: PublicContentKind[]; direction: "higher" | "lower" | "neutral";
}

export interface SourceCapability {
  platform: ContentPlatform; provider: string; enabled: boolean; contentKinds: PublicContentKind[];
  targetTypes: SourceTarget["type"][]; keywordSearch: "scoped" | "global" | "none";
  metrics: MetricDefinition[]; observationModel: "archive" | "snapshot"; limitations: string[];
  refreshByIds?: boolean; requestResourceUpperBound?: number; automaticRequestReplay?: boolean;
}

const SourcePatch = Type.Partial(Type.Pick(SourceInput, [
  "label", "sourceGroup", "tags", "locale", "fetchPolicy", "schedule", "tier", "ownerEntityId", "feedLane", "readerPolicy", "qualityGrade",
]));

export const SourceUpdate = strictMerge([
  SourcePatch,
  Type.Object({
    fallbackProvider: Type.Optional(Type.Union([FallbackProvider, Type.Null()])),
    state: Type.Optional(Source.properties.state),
    revision: Type.Integer({ minimum: 1 }),
  }),
]);

export const ResearchPlanPreviewInput = Type.Object(
  {
    projectId: Type.Optional(Id),
    sourceId: Type.Optional(Id),
    platform: Type.Optional(Type.Union([Type.Literal("reddit"), Type.Literal("x")])),
    targetType: Type.Optional(Type.Union([Type.Literal("community"), Type.Literal("account"), Type.Literal("search")])),
    targetValue: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    from: DateTime,
    to: DateTime,
    limit: Type.Integer({ minimum: 1, maximum: KAIX_MAX_POSTS }),
    includeComments: Type.Optional(Type.Boolean()),
    maxCommentPosts: Type.Optional(Type.Integer({ minimum: 1, maximum: KAIX_COMMENT_POST_CAP })),
    maxCommentsPerPost: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
    useFallback: Type.Optional(Type.Boolean()),
    queryHints: Type.Optional(QueryHints),
  },
  { additionalProperties: false },
);

export const ResearchPlanPrepareSourceInput = Type.Required(Type.Pick(ResearchPlanPreviewInput, [
  'platform', 'targetType', 'targetValue',
]));

export type ResearchPlanPreviewRequest = Static<typeof ResearchPlanPreviewInput>;

export const ResearchPlanCollectInput = ResearchPlanPreviewInput;
export type ResearchPlanCollectRequest = Static<typeof ResearchPlanCollectInput>;

export type ResearchCollectionRestriction =
  | "target_unavailable" | "manual_disabled" | "provider_choice" | "scope_limit"
  | "provider_unavailable" | "network_disabled" | "credential_missing" | "credential_invalid"
  | "charge_unresolved" | "source_inactive" | "source_access"
  | "budget_unavailable" | "quota_exhausted" | "unsupported_scope";

export const BatchVisibilityInput = Type.Object(
  { visibility: Type.Union([Type.Literal("private"), Type.Literal("shared")]) },
  { additionalProperties: false },
);

export const UserRssPreviewInput = Type.Object(
  {
    url: Type.String({ minLength: 8, maxLength: 2048 }),
  },
  { additionalProperties: false },
);

export const UserRssSubscribeInput = Type.Object(
  {
    url: Type.String({ minLength: 8, maxLength: 2048 }),
    label: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    sourceGroup: Type.Optional(SourceGroup),
    locale: Type.Optional(SourceLocale),
  },
  { additionalProperties: false },
);

export const UserRssSubscriptionPatch = Type.Object(
  {
    customLabel: Type.Union([Type.String({ minLength: 1, maxLength: 100 }), Type.Null()]),
  },
  { additionalProperties: false },
);

export const UserRssSubscription = Type.Object(
  {
    id: Id,
    sourceId: Id,
    url: Type.String(),
    label: Type.String(),
    customLabel: NullableText,
    sourceGroup: SourceGroup,
    locale: SourceLocale,
    state: Type.Union([Type.Literal("active"), Type.Literal("paused"), Type.Literal("archived")]),
    lastSuccessAt: Type.Union([DateTime, Type.Null()]),
    subscriberManaged: Type.Boolean(),
    createdAt: DateTime,
    updatedAt: DateTime,
  },
  { additionalProperties: false },
);

export const UserRssSubscriptionQuota = Type.Object(
  {
    used: Type.Integer({ minimum: 0 }),
    limit: Type.Integer({ minimum: 1 }),
    remaining: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

export const UserRssSubscriptionList = Type.Object(
  {
    items: Type.Array(UserRssSubscription),
    quota: UserRssSubscriptionQuota,
  },
  { additionalProperties: false },
);

export const UserRssSubscribeResponse = Type.Object(
  {
    subscription: UserRssSubscription,
    sharedSourceReused: Type.Boolean(),
    alreadySubscribed: Type.Boolean(),
    quota: UserRssSubscriptionQuota,
  },
  { additionalProperties: false },
);

export type CollectionSourcePreview = Static<typeof SourcePreview>;
export type UserRssSubscriptionDto = Static<typeof UserRssSubscription>;
