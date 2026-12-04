import { Type, type Static } from "@sinclair/typebox";
import { DateTime, Id, Kind, Platform, SourceLocalePattern } from "./common";
import { TranslationFragment } from "./content";

export const ResearchTranslationQuery = Type.Object({
  cursor: Type.Optional(Type.Integer({ minimum: 0 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 40 })),
  section: Type.Optional(Type.Union([Type.Literal("summary"), Type.Literal("evidence"), Type.Literal("terms")])),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  bucket: Type.Optional(Type.Integer({ minimum: 0, maximum: 32767 })),
  evidenceLimit: Type.Optional(Type.Integer({ minimum: 1, maximum: 40 })),
  fingerprint: Type.Optional(Type.String({ pattern: "^[a-f0-9]{64}$" })),
  kind: Type.Optional(Type.Union([Type.Literal("discovery"), Type.Literal("mention_matrix")])),
}, { additionalProperties: false });
export const SubmitResearchTranslations = Type.Object({
  generation: Type.Integer({ minimum: 0 }),
  fingerprint: Type.String({ pattern: "^[a-f0-9]{64}$" }),
  fragmentIds: Type.Array(Type.String({ pattern: "^[a-f0-9]{64}$" }), { minItems: 1, maxItems: 40, uniqueItems: true }),
  section: ResearchTranslationQuery.properties.section,
  offset: ResearchTranslationQuery.properties.offset,
  bucket: ResearchTranslationQuery.properties.bucket,
  evidenceLimit: ResearchTranslationQuery.properties.evidenceLimit,
  kind: ResearchTranslationQuery.properties.kind,
}, { additionalProperties: false });
export const ResearchTranslations = Type.Object({
  generation: Type.Integer({ minimum: 0 }),
  fingerprint: Type.String(),
  fragments: Type.Array(TranslationFragment, { maxItems: 40 }),
  nextCursor: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
}, { additionalProperties: false });

export const ResearchTimeBasis = Type.Union([
  Type.Literal("published"),
  Type.Literal("collected"),
]);

export const ResearchBucket = Type.Union([
  Type.Literal("6h"),
  Type.Literal("day"),
]);

export const AnalysisScopeInput = Type.Object(
  {
    targetKeys: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 100 })),
    sourceIds: Type.Optional(Type.Array(Id, { maxItems: 100 })),
    batchIds: Type.Optional(Type.Array(Id, { maxItems: 200 })),
    from: Type.Optional(DateTime),
    to: Type.Optional(DateTime),
    timeBasis: Type.Optional(ResearchTimeBasis),
    platforms: Type.Optional(Type.Array(Platform, { maxItems: 10 })),
    kinds: Type.Optional(Type.Array(Kind, { maxItems: 10 })),
    communities: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 120 }), { maxItems: 50 })),
    languages: Type.Optional(Type.Array(Type.String({ pattern: SourceLocalePattern }), { maxItems: 20 })),
    signal: Type.Optional(Type.Union([Type.Literal("discussion"), Type.Literal("pain")])),
    threadAware: Type.Optional(Type.Boolean()),
    bucket: Type.Optional(ResearchBucket),
    includeUndated: Type.Optional(Type.Boolean()),
    lang: Type.Optional(Type.Union([Type.Literal("zh"), Type.Literal("en")])),
  },
  { additionalProperties: false },
);

export type AnalysisScopeRequest = Static<typeof AnalysisScopeInput>;

const MonitorResearchTimeBasis = Type.Union([ResearchTimeBasis, Type.Literal("published_at_or_first_seen")]);
const MonitorResearchScopeInput = Type.Object({
  ...Type.Omit(AnalysisScopeInput, ["batchIds", "timeBasis", "threadAware", "bucket", "lang"]).properties,
  timeBasis: Type.Optional(MonitorResearchTimeBasis),
}, { additionalProperties: false });
export type MonitorResearchScopeRequest = Static<typeof MonitorResearchScopeInput>;

export interface ResearchBatchNode {
  batchId: string;
  jobId: string | null;
  sourceId: string;
  sourceLabel: string;
  platform: "reddit" | "x" | "bluesky" | "web";
  provider: string;
  deliveryMode: string;
  label: string;
  itemCount: number;
  visibility: "private" | "shared";
  status: "enabled" | "disabled" | "removed" | "source_linked";
  createdAt: string;
}

export interface ResearchTargetGroup {
  key: string;
  label: string;
  targetType: string;
  platforms: Array<"reddit" | "x" | "bluesky" | "web">;
  sourceIds: string[];
  batchCount: number;
  totalBatchItems: number;
  batches: ResearchBatchNode[];
}

export interface ResearchScopeTreeResponse {
  project: {
    id: string;
    name: string;
    description: string | null;
    datasetMode: "batch" | "source_filter";
    visibility: "private" | "shared";
    revision: number;
    threadAware: boolean;
    includePushInTrends: boolean;
    canEdit: boolean;
  };
  dataVersion: string;
  targetGroups: ResearchTargetGroup[];
  availablePlatforms: Array<{ platform: "reddit" | "x" | "bluesky" | "web"; count: number }>;
  availableKinds: Array<{ kind: "post" | "comment" | "article"; count: number }>;
  availableCommunities: Array<{ community: string; count: number }>;
  availableLanguages: Array<{ language: string; count: number }>;
  dateBounds: {
    minPublishedAt: string | null;
    maxPublishedAt: string | null;
    minCollectedAt: string | null;
    maxCollectedAt: string | null;
    totalCount: number;
    undatedCount: number;
  };
}

export interface NormalizedAnalysisScope {
  emptySelection: boolean;
  selectedTargetKeys: string[];
  selectedSourceIds: string[];
  selectedBatchIds: string[];
  from: string | null;
  to: string | null;
  timeBasis: "published" | "collected";
  platforms: Array<"reddit" | "x" | "bluesky" | "web">;
  kinds: Array<"post" | "comment" | "article">;
  communities: string[];
  languages: string[];
  signal: "discussion" | "pain" | null;
  threadAware: boolean;
  bucket: "6h" | "day";
  includeUndated: boolean;
}

export type NormalizedMonitorResearchScope = Omit<NormalizedAnalysisScope, "timeBasis"> & {
  timeBasis: Static<typeof MonitorResearchTimeBasis>;
};

export interface AnalysisMethodology {
  dedupBasis: "canonical_content_id" | "thread_root_anchor";
  groupingBasis:
    | "none"
    | "time_bucket"
    | "collection_target"
    | "platform"
    | "community"
    | "kind"
    | "engagement"
    | "term"
    | "matrix"
    | "sentiment"
    | "topic";
  denominatorLabel: string;
  denominatorValue: number;
  multiMembershipAllowed: boolean;
  notes: string[];
}

export interface AnalysisCoverage {
  model: "stored_sample" | "partial_sample" | "empty_scope";
  label: string;
  datedCount: number;
  undatedCount: number;
  isCompleteScope: boolean;
}

export interface AnalysisEvidenceRef {
  filterPatch: Record<string, unknown>;
  label: string;
}

export interface AnalysisBlock<TData = unknown> {
  analysisId: string;
  methodVersion: string;
  projectId: string;
  scope: NormalizedAnalysisScope;
  dataVersion: string;
  sampleCount: number;
  coverage: AnalysisCoverage;
  methodology: AnalysisMethodology;
  summaryText: string;
  summaryBullets: string[];
  data: TData;
  evidence?: AnalysisEvidenceRef;
  generatedAt: string;
  status: "ok" | "empty" | "error";
}

export interface L1ScaleData {
  deduplicatedContentCount: number;
  threadAnchorCount: number;
  postsCount: number;
  commentsCount: number;
  articlesCount: number;
  sourcesCount: number;
  communitiesCount: number;
  authorsCount: number;
  reportedPlatformCommentsSum: number;
  undatedCount: number;
  multiTargetOverlapCount: number;
}

export interface L1TrendPoint {
  bucket: string;
  totalCount: number;
  postsCount: number;
  commentsCount: number;
  articlesCount: number;
  byPlatform: Array<{ platform: "reddit" | "x" | "bluesky" | "web"; count: number }>;
}

export interface L1KeywordRow {
  targetKey: string;
  label: string;
  targetType: string;
  platforms: Array<"reddit" | "x" | "bluesky" | "web">;
  contentCount: number;
  postsCount: number;
  commentsCount: number;
  articlesCount: number;
  sharePct: number;
  exclusiveCount: number;
  overlapCount: number;
}

export interface L1PlatformRow {
  platform: "reddit" | "x" | "bluesky" | "web";
  contentCount: number;
  postsCount: number;
  commentsCount: number;
  articlesCount: number;
  sharePct: number;
}

export interface L1SourceRankingItem {
  key: string;
  label: string;
  kind: "community" | "source";
  platform: "reddit" | "x" | "bluesky" | "web" | "mixed";
  contentCount: number;
  postsCount: number;
  commentsCount: number;
  sharePct: number;
  avgEngagementScore: number;
}

export interface L1KindRow {
  platform: "reddit" | "x" | "bluesky" | "web";
  postsCount: number;
  commentsCount: number;
  articlesCount: number;
  totalCount: number;
}

export interface L1PlatformEngagementSummary {
  platform: "reddit" | "x" | "bluesky" | "web";
  sampleCount: number;
  postCount: number;
  primaryMetricLabel: string;
  totalPrimaryMetric: number;
  avgPrimaryMetric: number;
  reportedRepliesSum: number;
  collectedCommentsCount: number;
  totalViews: number | null;
  totalReposts: number | null;
  avgEngagementScore: number;
  avgDiscussionRatio: number;
}

export interface L1RepresentativeItem {
  id: string;
  platform: "reddit" | "x" | "bluesky" | "web";
  kind: "post" | "comment" | "article";
  externalId: string;
  title: string | null;
  cleanExcerpt: string | null;
  url: string | null;
  authorHandle: string | null;
  communityName: string | null;
  publishedAt: string | null;
  metricScore: number | null;
  metricLikes: number | null;
  metricComments: number | null;
  metricViews: number | null;
  metricReposts: number | null;
  engagementScore: number;
  intentTag: string | null;
  targetLabels: string[];
}

export interface L1OverviewResponse {
  projectId: string;
  projectName: string;
  dataVersion: string;
  generatedAt: string;
  scope: NormalizedAnalysisScope;
  analyses: {
    scale: AnalysisBlock<L1ScaleData>;
    trend: AnalysisBlock<{ points: L1TrendPoint[]; bucket: "6h" | "day"; undatedCount: number; population: "authorized_stored_records"; missingBuckets: "unknown_coverage" }>;
    keywords: AnalysisBlock<{ rows: L1KeywordRow[]; deduplicatedTotal: number; overlapTotal: number }>;
    platforms: AnalysisBlock<{ rows: L1PlatformRow[]; deduplicatedTotal: number }>;
    sources: AnalysisBlock<{
      communities: L1SourceRankingItem[];
      collectionSources: L1SourceRankingItem[];
      deduplicatedTotal: number;
    }>;
    kinds: AnalysisBlock<{
      byPlatform: L1KindRow[];
      totals: { posts: number; comments: number; articles: number; total: number };
    }>;
    engagement: AnalysisBlock<{
      platforms: L1PlatformEngagementSummary[];
      reportedVsCollected: { reportedPlatformComments: number; collectedComments: number };
    }>;
    topContent: AnalysisBlock<{ items: L1RepresentativeItem[]; totalInScope: number }>;
  };
}

// ============================================================================
// Phase 2: L2 (Topics & Comparison) & L3 (Deep Research Tasks & Cache)
// ============================================================================

export const L2ComparisonInput = Type.Object(
  {
    ...(AnalysisScopeInput.properties),
    compareMode: Type.Optional(Type.Union([Type.Literal("target"), Type.Literal("batch")])),
    samplingStrategy: Type.Optional(Type.Union([Type.Literal("stratified"), Type.Literal("top_engagement")])),
    topN: Type.Optional(Type.Integer({ minimum: 5, maximum: 50 })),
    windowSplitAt: Type.Optional(Type.String({ format: "date-time" })),
    anomalySensitivity: Type.Optional(
      Type.Union([Type.Literal("low"), Type.Literal("medium"), Type.Literal("high")]),
    ),
  },
  { additionalProperties: false },
);
export type L2ComparisonRequest = Static<typeof L2ComparisonInput>;

const MentionDefinition = Type.Object({
  label: Type.String({ minLength: 1, maxLength: 80 }),
  aliases: Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { minItems: 1, maxItems: 5 }),
}, { additionalProperties: false });

const MentionReviewVerdict = Type.Union([
  Type.Literal("supports"), Type.Literal("contradicts"), Type.Literal("uncertain"), Type.Literal("irrelevant"),
]);
const MentionReviewReference = Type.Object({
  contentId: Id,
  field: Type.Union([Type.Literal("title"), Type.Literal("body_text")]),
  projectionSha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
  objectStart: Type.Integer({ minimum: 0 }),
  objectEnd: Type.Integer({ minimum: 0 }),
  attributeStart: Type.Integer({ minimum: 0 }),
  attributeEnd: Type.Integer({ minimum: 0 }),
}, { additionalProperties: false });

export const MentionMatrixInput = Type.Object({
  scope: AnalysisScopeInput,
  analysisMode: Type.Optional(Type.Union([Type.Literal("sampled"), Type.Literal("all")])),
  objects: Type.Array(MentionDefinition, { minItems: 1, maxItems: 6 }),
  attributes: Type.Array(MentionDefinition, { minItems: 1, maxItems: 8 }),
  evidence: Type.Optional(Type.Object({
    objectLabel: Type.String({ minLength: 1, maxLength: 80 }),
    attributeLabel: Type.String({ minLength: 1, maxLength: 80 }),
    resultId: Id,
    offset: Type.Integer({ minimum: 0, maximum: 10000 }),
    limit: Type.Integer({ minimum: 1, maximum: 100 }),
    expectedFingerprint: Type.String({ pattern: "^[a-f0-9]{64}$" }),
  }, { additionalProperties: false })),
  review: Type.Optional(Type.Object({
    claim: Type.String({ minLength: 1, maxLength: 500 }),
    resultId: Id,
    expectedFingerprint: Type.String({ pattern: "^[a-f0-9]{64}$" }),
    entries: Type.Array(Type.Object({
      objectLabel: Type.String({ minLength: 1, maxLength: 80 }),
      attributeLabel: Type.String({ minLength: 1, maxLength: 80 }),
      verdict: MentionReviewVerdict,
      reference: MentionReviewReference,
    }, { additionalProperties: false }), { minItems: 1, maxItems: 100 }),
  }, { additionalProperties: false })),
}, { additionalProperties: false });
export type MentionMatrixRequest = Static<typeof MentionMatrixInput>;
export const MonitorMentionMatrixInput = Type.Object({
  ...Type.Omit(MentionMatrixInput, ["scope"]).properties,
  scope: Type.Optional(MonitorResearchScopeInput),
}, { additionalProperties: false });
export type MonitorMentionMatrixRequest = Static<typeof MonitorMentionMatrixInput>;

const MentionMatch = Type.Object({
  text: Type.String(),
  start: Type.Integer({ minimum: 0 }),
  end: Type.Integer({ minimum: 0 }),
  ambiguous: Type.Boolean(),
});

const MentionSensitivity = Type.Union([Type.Null(), Type.Object({
  excludedObjectCount: Type.Integer({ minimum: 1 }),
  excludedCoMentionCountMin: Type.Integer({ minimum: 0 }),
  excludedCoMentionCountMax: Type.Integer({ minimum: 0 }),
  remainingObjectCount: Type.Integer({ minimum: 0 }),
  remainingCoMentionCountMin: Type.Integer({ minimum: 0 }),
  remainingCoMentionCountMax: Type.Integer({ minimum: 0 }),
  remainingSharePctMin: Type.Union([Type.Number(), Type.Null()]),
  remainingSharePctMax: Type.Union([Type.Number(), Type.Null()]),
  tiedLargestGroups: Type.Integer({ minimum: 1 }),
})]);

const MentionEvidence = Type.Object({
  contentId: Id,
  platform: Platform,
  field: Type.Union([Type.Literal("title"), Type.Literal("body_text")]),
  projectionSha256: Type.String(),
  fieldTruncated: Type.Boolean(),
  excerpt: Type.String(),
  excerptStart: Type.Integer({ minimum: 0 }),
  excerptEnd: Type.Integer({ minimum: 0 }),
  excerptTruncated: Type.Boolean(),
  objectMatch: MentionMatch,
  attributeMatch: MentionMatch,
});

export const ResearchScopeStatistics = Type.Object({
  population: Type.Literal("authorized_stored_records"),
  totalCount: Type.Integer({ minimum: 0 }),
  availableTextCount: Type.Integer({ minimum: 0 }),
  withoutTextCount: Type.Integer({ minimum: 0 }),
  undatedCount: Type.Integer({ minimum: 0 }),
  timeBasis: MonitorResearchTimeBasis,
  bucket: ResearchBucket,
  timezone: Type.Literal("UTC"),
  missingBuckets: Type.Literal("unknown_coverage"),
  byPlatform: Type.Array(Type.Object({
    platform: Platform,
    totalCount: Type.Integer({ minimum: 0 }),
    availableTextCount: Type.Integer({ minimum: 0 }),
  })),
  byTime: Type.Array(Type.Object({
    bucket: DateTime,
    totalCount: Type.Integer({ minimum: 0 }),
    availableTextCount: Type.Integer({ minimum: 0 }),
  }), { maxItems: 366 }),
  timeBucketLimit: Type.Literal(366),
  omittedTimeBucketCount: Type.Integer({ minimum: 0 }),
}, { additionalProperties: false });
export type ResearchScopeStatistics = Static<typeof ResearchScopeStatistics>;

export const MentionMatrixResponse = Type.Object({
  projectId: Id,
  resultId: Id,
  expiresAt: DateTime,
  dataVersion: Type.String(),
  analysisFingerprint: Type.String(),
  snapshotAt: DateTime,
  generatedAt: DateTime,
  scope: Type.Object({
    emptySelection: Type.Boolean(),
    selectedTargetKeys: Type.Array(Type.String()),
    selectedSourceIds: Type.Array(Id),
    selectedBatchIds: Type.Array(Id),
    from: Type.Union([DateTime, Type.Null()]),
    to: Type.Union([DateTime, Type.Null()]),
    timeBasis: ResearchTimeBasis,
    platforms: Type.Array(Platform),
    kinds: Type.Array(Kind),
    communities: Type.Array(Type.String()),
    languages: Type.Array(Type.String()),
    signal: Type.Union([Type.Literal("discussion"), Type.Literal("pain"), Type.Null()]),
    threadAware: Type.Boolean(),
    bucket: ResearchBucket,
    includeUndated: Type.Boolean(),
  }),
  method: Type.Object({
    version: Type.Literal("literal-sentence-cooccurrence-v2"),
    offsetUnit: Type.Literal("utf16_code_units_half_open"),
    projection: Type.Union([Type.Literal("postgres_left_title_512_body_4000_codepoints_v1"), Type.Literal("postgres_full_title_body_v1")]),
    segmentationEngine: Type.String(),
    notes: Type.Array(Type.String()),
  }),
  objects: Type.Array(MentionDefinition),
  attributes: Type.Array(MentionDefinition),
  review: Type.Union([Type.Null(), Type.Object({
    claim: Type.String(),
    method: Type.Literal("user_provided_assessments"),
    reviewFingerprint: Type.String(),
    reviewedCount: Type.Integer({ minimum: 0 }),
    unreviewedCandidateCount: Type.Integer({ minimum: 0 }),
  })]),
  evidencePage: Type.Union([Type.Null(), Type.Object({
    objectLabel: Type.String(),
    attributeLabel: Type.String(),
    offset: Type.Integer({ minimum: 0 }),
    limit: Type.Integer({ minimum: 1 }),
    hasMore: Type.Boolean(),
  })]),
  statistics: ResearchScopeStatistics,
  sampling: Type.Object({
    methodVersion: Type.Union([Type.Literal("platform-time-engagement-text-v2"), Type.Literal("all-scoped-records-v1")]),
    eligibleTextCount: Type.Integer({ minimum: 0 }),
    shortfallReasons: Type.Array(Type.Union([Type.Literal("no_text"), Type.Literal("text_population_exhausted"),
      Type.Literal("projection_without_text"), Type.Literal("byte_budget")])),
    strategy: Type.Union([Type.Literal("platform_time_engagement_stratified"), Type.Literal("all_scoped_records")]),
    seed: Type.String(),
    totalInScope: Type.Integer({ minimum: 0 }),
    scopeLimit: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
    sampleLimit: Type.Integer({ minimum: 0 }),
    candidateCount: Type.Integer({ minimum: 0 }),
    sampledCount: Type.Integer({ minimum: 0 }),
    sampledWithTextCount: Type.Integer({ minimum: 0 }),
    sampledWithoutTextCount: Type.Integer({ minimum: 0 }),
    includesAllScopeRecords: Type.Boolean(),
    sampledContentIds: Type.Array(Id),
    earliestSampleAt: Type.Union([DateTime, Type.Null()]),
    latestSampleAt: Type.Union([DateTime, Type.Null()]),
    undatedSampleCount: Type.Integer({ minimum: 0 }),
    estimatedInputBytes: Type.Integer({ minimum: 0 }),
    byteBudget: Type.Integer({ minimum: 0 }),
    truncatedByByteBudget: Type.Boolean(),
    titleTruncatedCount: Type.Integer({ minimum: 0 }),
    bodyTruncatedCount: Type.Integer({ minimum: 0 }),
    strata: Type.Array(Type.Object({
      platform: Platform,
      timeTier: Type.Integer({ minimum: 0, maximum: 3 }),
      engagementTier: Type.Integer({ minimum: 1, maximum: 3 }),
      scopeCount: Type.Integer({ minimum: 0 }),
      sampledCount: Type.Integer({ minimum: 0 }),
    })),
  }),
  comparisons: Type.Array(Type.Object({
    attributeLabel: Type.String(),
    status: Type.Union([Type.Literal("compared"), Type.Literal("insufficient_objects"),
      Type.Literal("no_co_mentions"), Type.Literal("ambiguous_aliases")]),
    eligibleObjectCount: Type.Integer({ minimum: 0 }),
    minimumObjectMentionCount: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
    ambiguousObjectLabels: Type.Array(Type.String()),
    overlappingObjectLabels: Type.Array(Type.String()),
    leadingObjectLabels: Type.Array(Type.String()),
    highestSharePct: Type.Union([Type.Number(), Type.Null()]),
  })),
  cells: Type.Array(Type.Object({
    objectLabel: Type.String(),
    attributeLabel: Type.String(),
    objectMentionCount: Type.Integer({ minimum: 0 }),
    objectUnknownAuthorCount: Type.Integer({ minimum: 0 }),
    objectUnknownThreadCount: Type.Integer({ minimum: 0 }),
    objectAmbiguousAliasCount: Type.Integer({ minimum: 0 }),
    objectMultiMentionCount: Type.Integer({ minimum: 0 }),
    contentCount: Type.Integer({ minimum: 0 }),
    ambiguousEvidenceCount: Type.Integer({ minimum: 0 }),
    sampleSharePct: Type.Union([Type.Number(), Type.Null()]),
    shareOfObjectMentionsPct: Type.Union([Type.Number(), Type.Null()]),
    sensitivity: Type.Object({
      withoutLargestKnownAuthor: MentionSensitivity,
      withoutLargestExplicitThread: MentionSensitivity,
    }),
    review: Type.Union([Type.Null(), Type.Object({
      supports: Type.Integer({ minimum: 0 }),
      contradicts: Type.Integer({ minimum: 0 }),
      uncertain: Type.Integer({ minimum: 0 }),
      irrelevant: Type.Integer({ minimum: 0 }),
      unreviewed: Type.Integer({ minimum: 0 }),
      evidence: Type.Array(Type.Object({ verdict: MentionReviewVerdict, evidence: MentionEvidence })),
    })]),
    distinctPlatformHandles: Type.Integer({ minimum: 0 }),
    unknownAuthorCount: Type.Integer({ minimum: 0 }),
    largestAuthorContentCount: Type.Integer({ minimum: 0 }),
    distinctExplicitThreads: Type.Integer({ minimum: 0 }),
    unknownThreadCount: Type.Integer({ minimum: 0 }),
    largestThreadContentCount: Type.Integer({ minimum: 0 }),
    evidence: Type.Array(MentionEvidence),
    evidenceTruncated: Type.Boolean(),
  })),
}, { additionalProperties: false });
export type MentionMatrixResponse = Static<typeof MentionMatrixResponse>;
export const MonitorMentionMatrixResponse = Type.Object({
  monitorId: Id,
  ...Type.Omit(MentionMatrixResponse, ["projectId", "scope"]).properties,
  scope: Type.Object({ ...MentionMatrixResponse.properties.scope.properties, timeBasis: MonitorResearchTimeBasis }),
}, { additionalProperties: false });
export type MonitorMentionMatrixResponse = Static<typeof MonitorMentionMatrixResponse>;

const DiscoveryEvidenceKind = Type.Union([Type.Literal("keyword"), Type.Literal("phrase")]);
export const ResearchDiscoveryInput = Type.Object({
  scope: Type.Optional(AnalysisScopeInput),
  analysisMode: MentionMatrixInput.properties.analysisMode,
  evidence: Type.Optional(Type.Object({
    kind: DiscoveryEvidenceKind,
    key: Type.String({ minLength: 1, maxLength: 200 }),
    resultId: Id,
    offset: Type.Integer({ minimum: 0, maximum: 10000 }),
    limit: Type.Integer({ minimum: 1, maximum: 20 }),
    expectedFingerprint: Type.String({ pattern: "^[a-f0-9]{64}$" }),
  }, { additionalProperties: false })),
}, { additionalProperties: false });
export type ResearchDiscoveryRequest = Static<typeof ResearchDiscoveryInput>;

export const MonitorResearchDiscoveryInput = Type.Object({
  scope: Type.Optional(MonitorResearchScopeInput),
  analysisMode: ResearchDiscoveryInput.properties.analysisMode,
  evidence: ResearchDiscoveryInput.properties.evidence,
}, { additionalProperties: false });
export type MonitorResearchDiscoveryRequest = Static<typeof MonitorResearchDiscoveryInput>;

const DiscoveryEvidence = Type.Object({
  contentId: Id,
  platform: Platform,
  field: Type.Union([Type.Literal("title"), Type.Literal("body_text")]),
  projectionSha256: Type.String(),
  fieldTruncated: Type.Boolean(),
  excerpt: Type.String({ maxLength: 512 }),
  excerptStart: Type.Integer({ minimum: 0 }),
  excerptEnd: Type.Integer({ minimum: 0 }),
  sentenceStart: Type.Integer({ minimum: 0 }),
  sentenceEnd: Type.Integer({ minimum: 0 }),
  excerptTruncated: Type.Boolean(),
});
const DiscoveryCounts = {
  contentCount: Type.Integer({ minimum: 0 }),
  occurrences: Type.Integer({ minimum: 0 }),
  sampleSharePct: Type.Union([Type.Number(), Type.Null()]),
  byPlatform: Type.Array(Type.Object({
    platform: Platform,
    sampleTextCount: Type.Integer({ minimum: 1 }),
    contentCount: Type.Integer({ minimum: 0 }),
    sharePct: Type.Number(),
  })),
  distinctPlatformHandles: Type.Integer({ minimum: 0 }),
  unknownAuthorCount: Type.Integer({ minimum: 0 }),
  largestAuthorContentCount: Type.Integer({ minimum: 0 }),
  distinctExplicitThreads: Type.Integer({ minimum: 0 }),
  unknownThreadCount: Type.Integer({ minimum: 0 }),
  largestThreadContentCount: Type.Integer({ minimum: 0 }),
  evidence: Type.Array(DiscoveryEvidence),
  evidenceTruncated: Type.Boolean(),
};
const DiscoveryResponseFields = {
  resultId: Id,
  expiresAt: DateTime,
  dataVersion: Type.String(),
  analysisFingerprint: Type.String(),
  snapshotAt: DateTime,
  generatedAt: DateTime,
  scope: MentionMatrixResponse.properties.scope,
  statistics: ResearchScopeStatistics,
  sampling: MentionMatrixResponse.properties.sampling,
  status: Type.Union([Type.Literal("ready"), Type.Literal("empty_scope"),
    Type.Literal("no_text"), Type.Literal("no_recognized_tokens")]),
  method: Type.Object({
    version: Type.Literal("en-zh-keyword-discovery-v1"),
    offsetUnit: Type.Literal("utf16_code_units_half_open"),
    projection: MentionMatrixResponse.properties.method.properties.projection,
    segmentationEngine: Type.String(),
    tokenLimitPerContent: Type.Integer({ minimum: 1 }),
    notes: Type.Array(Type.String()),
  }),
  recognizedTextCount: Type.Integer({ minimum: 0 }),
  unrecognizedTextCount: Type.Integer({ minimum: 0 }),
  tokenLimitReachedCount: Type.Integer({ minimum: 0 }),
  evidencePage: Type.Union([Type.Null(), Type.Object({
    kind: DiscoveryEvidenceKind,
    key: Type.String(),
    offset: Type.Integer({ minimum: 0 }),
    limit: Type.Integer({ minimum: 1 }),
    hasMore: Type.Boolean(),
  })]),
  keywords: Type.Array(Type.Object({ term: Type.String(), ...DiscoveryCounts })),
  phrases: Type.Array(Type.Object({ phrase: Type.String(), ...DiscoveryCounts })),
};
export const ResearchDiscoveryResponse = Type.Object({ projectId: Id, ...DiscoveryResponseFields }, { additionalProperties: false });
export type ResearchDiscoveryResponse = Static<typeof ResearchDiscoveryResponse>;
export const MonitorResearchDiscoveryResponse = Type.Object({
  monitorId: Id,
  ...DiscoveryResponseFields,
  scope: Type.Object({ ...MentionMatrixResponse.properties.scope.properties, timeBasis: MonitorResearchTimeBasis }),
}, { additionalProperties: false });
export type MonitorResearchDiscoveryResponse = Static<typeof MonitorResearchDiscoveryResponse>;

export interface L2TermItem {
  term: string;
  termCount: number;
  docCount: number;
  sharePct: number;
  avgScore?: number;
}

export interface L2CooccurrenceData {
  terms: string[];
  cells: Array<{ termA: string; termB: string; coCount: number; lift: number }>;
  topPairs: Array<{ termA: string; termB: string; coCount: number; lift: number }>;
}

export interface L2ObjectComparisonRow {
  objectKey: string;
  label: string;
  objectType: string;
  contentCount: number;
  postsCount: number;
  commentsCount: number;
  sharePct: number;
  exclusiveCount: number;
  overlapCount: number;
  avgEngagementScore: number;
  reportedCommentsSum: number;
}

export interface L2MultiSeriesTrendPoint {
  bucket: string;
  series: Array<{ objectKey: string; label: string; count: number; sharePct: number }>;
  totalCount: number;
}

export interface L2MatrixCell {
  objectKey: string;
  objectLabel: string;
  colKey: string;
  colLabel: string;
  count: number;
  sharePct: number;
}

export interface L2GroupDistinctiveItem {
  objectKey: string;
  label: string;
  contentCount: number;
  distinctiveTerms: Array<{ term: string; score: number; docCount: number; inGroupPct: number; restPct: number }>;
}

export interface L2OverlapCell {
  rowKey: string;
  rowLabel: string;
  colKey: string;
  colLabel: string;
  intersectionCount: number;
  unionCount: number;
  jaccardPct: number;
}

export interface L2WindowCompareRow {
  metric: string;
  label: string;
  previousValue: number;
  currentValue: number;
  delta: number | null;
  deltaPct: number | null;
  status: "up" | "down" | "flat" | "new" | "unknown";
}

export interface L2HotTermSeries {
  term: string;
  totalDocCount: number;
  growthPct: number | null;
  points: Array<{ bucket: string; count: number }>;
}

export interface L2AnomalyPoint {
  bucket: string;
  count: number;
  baselineAvg: number;
  zScore: number;
  isAnomaly: boolean;
  direction: "spike" | "drop" | "normal";
  topTerms: string[];
  topItemIds: string[];
}

export interface L2WindowTermShift {
  term: string;
  beforeCount: number;
  afterCount: number;
  beforeEvidenceIds: string[];
  afterEvidenceIds: string[];
  beforeSharePct: number;
  afterSharePct: number;
  deltaPctPoints: number;
  direction: "rising" | "falling";
}

export interface L2SamplingSummary {
  strategy: "stratified" | "top_engagement";
  candidateCount: number;
  sampledCount: number;
  inputBytes: number;
  byteBudget: number;
  truncatedByByteBudget: boolean;
  seed: string;
}

export interface L2ComparisonResponse {
  projectId: string;
  projectName: string;
  dataVersion: string;
  cacheStatus: "hit" | "miss";
  sampledCount: number;
  totalInScope: number;
  isSampled: boolean;
  sampling?: L2SamplingSummary;
  generatedAt: string;
  scope: NormalizedAnalysisScope;
  compareMode: "target" | "batch";
  analyses: {
    unigrams: AnalysisBlock<{ items: L2TermItem[] }>;
    bigrams: AnalysisBlock<{ items: L2TermItem[] }>;
    trigrams: AnalysisBlock<{ items: L2TermItem[] }>;
    tfidf: AnalysisBlock<{ items: L2TermItem[] }>;
    cooccurrence: AnalysisBlock<L2CooccurrenceData>;
    objectCounts: AnalysisBlock<{ rows: L2ObjectComparisonRow[]; deduplicatedTotal: number }>;
    objectTrends: AnalysisBlock<{ points: L2MultiSeriesTrendPoint[]; objects: Array<{ key: string; label: string }> }>;
    objectPlatformMatrix: AnalysisBlock<{ rows: Array<{ key: string; label: string }>; cols: Array<{ key: string; label: string }>; cells: L2MatrixCell[] }>;
    objectCommunityMatrix: AnalysisBlock<{ rows: Array<{ key: string; label: string }>; cols: Array<{ key: string; label: string }>; cells: L2MatrixCell[] }>;
    objectDistinctiveTerms: AnalysisBlock<{ groups: L2GroupDistinctiveItem[] }>;
    overlapMatrix: AnalysisBlock<{ objects: Array<{ key: string; label: string; count: number }>; cells: L2OverlapCell[] }>;
    windowComparison: AnalysisBlock<{
      splitAt: string;
      splitBasis?: "explicit" | "scope_midpoint" | "observed_midpoint";
      population?: "authorized_stored_records";
      beforeLabel: string;
      afterLabel: string;
      beforeCount: number;
      afterCount: number;
      metrics: L2WindowCompareRow[];
    }>;
    hotTermTrends: AnalysisBlock<{
      buckets: string[];
      series: L2HotTermSeries[];
      missingBuckets?: "unknown_coverage";
      missingBucketCount?: number;
    }>;
    anomalyDetection: AnalysisBlock<{
      sensitivity: "low" | "medium" | "high";
      thresholdZ: number;
      anomalyCount: number;
      population?: "authorized_stored_records";
      missingBuckets?: "unknown_coverage";
      missingBucketCount?: number;
      baselineSufficient?: boolean;
      points: L2AnomalyPoint[];
    }>;
    windowTermShifts: AnalysisBlock<{
      splitAt: string;
      beforeSampleCount: number;
      afterSampleCount: number;
      rising: L2WindowTermShift[];
      falling: L2WindowTermShift[];
    }>;
  };
}

export const ResearchTaskType = Type.Union([
  Type.Literal("sentiment"),
  Type.Literal("topic_modeling"),
]);
export type ResearchTaskTypeValue = Static<typeof ResearchTaskType>;

export const ResearchTaskStatus = Type.Union([
  Type.Literal("queued"),
  Type.Literal("running"),
  Type.Literal("succeeded"),
  Type.Literal("failed"),
  Type.Literal("cancelled"),
]);
export type ResearchTaskStatusValue = Static<typeof ResearchTaskStatus>;

export const CreateResearchTaskInput = Type.Object(
  {
    taskType: ResearchTaskType,
    scope: AnalysisScopeInput,
    config: Type.Optional(
      Type.Object(
        {
          sampleLimit: Type.Optional(Type.Integer({ minimum: 20, maximum: 50_000 })),
          numTopics: Type.Optional(Type.Integer({ minimum: 2, maximum: 12 })),
          maxVocab: Type.Optional(Type.Integer({ minimum: 50, maximum: 1500 })),
          languageMode: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("zh"), Type.Literal("en")])),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type CreateResearchTaskRequest = Static<typeof CreateResearchTaskInput>;

export interface L3SentimentDistribution {
  label: "positive" | "neutral" | "negative" | "unclassified";
  count: number;
  sharePct: number;
}

export interface L3SentimentSummary {
  taskType: "sentiment";
  algorithmVersion: string;
  sampleCount: number;
  classifiedCount: number;
  unclassifiedCount: number;
  counts: L3SentimentDistribution[];
  trend: Array<{
    bucket: string;
    positive: number;
    neutral: number;
    negative: number;
    unclassified: number;
  }>;
  byPlatform: Array<{
    platform: "reddit" | "x" | "bluesky" | "web";
    positive: number;
    neutral: number;
    negative: number;
    unclassified: number;
    total: number;
  }>;
  byTarget: Array<{
    targetKey: string;
    targetLabel: string;
    positive: number;
    neutral: number;
    negative: number;
    unclassified: number;
    total: number;
  }>;
  exemplars: Array<{
    contentId: string;
    label: "positive" | "neutral" | "negative";
    score: number;
    title: string | null;
    excerpt: string;
    platform: "reddit" | "x" | "bluesky" | "web";
  }>;
  summaryText: string;
  summaryBullets: string[];
}

export interface L3TopicItem {
  topicIndex: number;
  label: string;
  topTerms: Array<{ term: string; weight: number }>;
  docCount: number;
  sharePct: number;
  avgScore: number;
  representativeIds: string[];
  representativeExcerpts: Array<{ contentId: string; title: string | null; excerpt: string; platform: string }>;
}

export interface L3TopicSummary {
  taskType: "topic_modeling";
  algorithmVersion: string;
  sampleCount: number;
  vocabularySize: number;
  numTopics: number;
  unassignedCount: number;
  topics: L3TopicItem[];
  byTarget: Array<{
    targetKey: string;
    targetLabel: string;
    topicCounts: Array<{ topicIndex: number; count: number; sharePct: number }>;
  }>;
  summaryText: string;
  summaryBullets: string[];
}

export interface ResearchTaskStatusRecord {
  id: string;
  projectId: string;
  taskType: ResearchTaskTypeValue;
  status: ResearchTaskStatusValue;
  dataVersion: string;
  isStale: boolean;
  algorithmVersion: string;
  sampleLimit: number;
  sampleCount: number | null;
  progressPct: number;
  progressStage: string;
  resultAvailable: boolean;
  errorMessage: string | null;
  retryCount: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface ResearchTaskResultRecord {
  task: ResearchTaskStatusRecord;
  scope: NormalizedAnalysisScope;
  config: Record<string, unknown>;
  summary: (L3SentimentSummary | L3TopicSummary) & {
    inputLimits?: { byteBudgetReached: boolean; maxTitleChars: number; maxBodyChars: number };
  };
}

export const ResearchTaskParams = Type.Object(
  {
    id: Type.String({ format: "uuid" }),
    taskId: Type.String({ format: "uuid" }),
  },
  { additionalProperties: false },
);

export const ResearchTaskEvidenceQuery = Type.Object(
  {
    sentiment: Type.Optional(
      Type.Union([
        Type.Literal("positive"),
        Type.Literal("neutral"),
        Type.Literal("negative"),
        Type.Literal("unclassified"),
      ]),
    ),
    topicIndex: Type.Optional(Type.Integer({ minimum: 0, maximum: 20 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 5000 })),
  },
  { additionalProperties: false },
);
