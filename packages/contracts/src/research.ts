import { Type, type Static } from "@sinclair/typebox";
import { DateTime, Id, Kind, Platform, SourceLocalePattern } from "./common";
import type { DeepDiscoverySummary, DeepResearchDocument, NeedFinding } from "./research-findings";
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
export const AdhocResearchScopeInput = Type.Object({
  ...AnalysisScopeInput.properties,
  timeBasis: Type.Optional(MonitorResearchTimeBasis),
  query: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
  collectionJobId: Type.Optional(Id),
}, { additionalProperties: false });
export type AdhocResearchScopeRequest = Static<typeof AdhocResearchScopeInput>;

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
  query?: string;
  collectionJobId?: string;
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

const MentionDefinition = Type.Object({
  label: Type.String({ minLength: 1, maxLength: 80 }),
  aliases: Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { minItems: 1, maxItems: 5 }),
}, { additionalProperties: false });

const MentionReviewVerdict = Type.Union([
  Type.Literal("supports"), Type.Literal("contradicts"), Type.Literal("uncertain"), Type.Literal("irrelevant"),
]);
const MentionReviewPopulation = Type.Union([Type.Literal("co_mentions"), Type.Literal("need_expressions")]);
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
  identifyNeedExpressions: Type.Optional(Type.Boolean()),
  objects: Type.Array(MentionDefinition, { minItems: 1, maxItems: 6 }),
  attributes: Type.Array(MentionDefinition, { minItems: 1, maxItems: 8 }),
  evidence: Type.Optional(Type.Object({
    objectLabel: Type.String({ minLength: 1, maxLength: 80 }),
    attributeLabel: Type.String({ minLength: 1, maxLength: 80 }),
    resultId: Id,
    offset: Type.Integer({ minimum: 0, maximum: 10000 }),
    limit: Type.Integer({ minimum: 1, maximum: 100 }),
    needExpressionsOnly: Type.Optional(Type.Boolean()),
    expectedFingerprint: Type.String({ pattern: "^[a-f0-9]{64}$" }),
  }, { additionalProperties: false })),
  review: Type.Optional(Type.Object({
    claim: Type.String({ minLength: 1, maxLength: 500 }),
    resultId: Id,
    expectedFingerprint: Type.String({ pattern: "^[a-f0-9]{64}$" }),
    population: Type.Optional(MentionReviewPopulation),
    entries: Type.Array(Type.Object({
      objectLabel: Type.String({ minLength: 1, maxLength: 80 }),
      attributeLabel: Type.String({ minLength: 1, maxLength: 80 }),
      verdict: MentionReviewVerdict,
      reference: MentionReviewReference,
    }, { additionalProperties: false }), { maxItems: 100 }),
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
  needExpressionMatch: Type.Optional(Type.Object({
    text: Type.String(), start: Type.Integer({ minimum: 0 }), end: Type.Integer({ minimum: 0 }),
  })),
  needExpressionContext: Type.Optional(Type.Object({
    text: Type.String(), start: Type.Integer({ minimum: 0 }), end: Type.Integer({ minimum: 0 }), truncated: Type.Boolean(),
  })),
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
  needExpressionMethod: Type.Optional(Type.Object({
    version: Type.Literal("explicit-need-cues-v1"),
    notes: Type.Array(Type.String()),
  })),
  review: Type.Union([Type.Null(), Type.Object({
    claim: Type.String(),
    method: Type.Literal("user_provided_assessments"),
    population: MentionReviewPopulation,
    reviewFingerprint: Type.String(),
    candidateCount: Type.Integer({ minimum: 0 }),
    reviewedCount: Type.Integer({ minimum: 0 }),
    unreviewedCandidateCount: Type.Integer({ minimum: 0 }),
  })]),
  evidencePage: Type.Union([Type.Null(), Type.Object({
    objectLabel: Type.String(),
    attributeLabel: Type.String(),
    offset: Type.Integer({ minimum: 0 }),
    limit: Type.Integer({ minimum: 1 }),
    needExpressionsOnly: Type.Optional(Type.Boolean()),
    hasMore: Type.Boolean(),
  })]),
  statistics: ResearchScopeStatistics,
  sampling: Type.Object({
    methodVersion: Type.Union([Type.Literal("utc-day-community-engagement-v3"), Type.Literal("platform-time-engagement-text-v2"), Type.Literal("all-scoped-records-v1")]),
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
      community: Type.Optional(Type.Union([Type.String(), Type.Null()])),
      day: Type.Optional(Type.Union([Type.String(), Type.Null()])),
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
      candidateCount: Type.Integer({ minimum: 0 }),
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
    needExpressionCandidates: Type.Optional(Type.Object({
      contentCount: Type.Integer({ minimum: 0 }),
      ambiguousEvidenceCount: Type.Integer({ minimum: 0 }),
      sampleSharePct: Type.Union([Type.Number(), Type.Null()]),
      distinctPlatformHandles: Type.Integer({ minimum: 0 }),
      unknownAuthorCount: Type.Integer({ minimum: 0 }),
      largestAuthorContentCount: Type.Integer({ minimum: 0 }),
      distinctExplicitThreads: Type.Integer({ minimum: 0 }),
      unknownThreadCount: Type.Integer({ minimum: 0 }),
      largestThreadContentCount: Type.Integer({ minimum: 0 }),
      evidence: Type.Array(MentionEvidence),
      evidenceTruncated: Type.Boolean(),
    })),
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

export const ResearchTaskType = Type.Union([
  Type.Literal("discovery"),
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
          sampleLimit: Type.Optional(Type.Integer({ minimum: 20, maximum: 20_000 })),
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
export const CreateMonitorResearchTaskInput = Type.Object({
  ...CreateResearchTaskInput.properties,
  scope: Type.Optional(Type.Object({
    ...MonitorResearchScopeInput.properties,
    lang: AnalysisScopeInput.properties.lang,
  }, { additionalProperties: false })),
}, { additionalProperties: false });
export type CreateMonitorResearchTaskRequest = Static<typeof CreateMonitorResearchTaskInput>;
export const CreateAdhocResearchTaskInput = Type.Object({
  ...CreateResearchTaskInput.properties,
  scope: Type.Optional(AdhocResearchScopeInput),
}, { additionalProperties: false });
export type CreateAdhocResearchTaskRequest = Static<typeof CreateAdhocResearchTaskInput>;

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
  cleanTitle?: string;
  topTerms: Array<{ term: string; weight: number }>;
  docCount: number;
  sharePct: number;
  avgScore: number;
  engagement?: { sumScore: number; medianScore: number | null; p90Score: number | null; uniqueAuthors: number };
  momentum?: {
    beforeCount: number;
    afterCount: number;
    growthPct: number | null;
    deltaSharePctPoints: number;
    status: "hot" | "rising" | "emerging" | "steady" | "fading";
    sparkline: Array<{ bucket: string; count: number }>;
  };
  sentiment?: { positive: number; neutral: number; negative: number; unclassified: number; netPolarity: number };
  representativeIds: string[];
  representativeExcerpts: Array<{ contentId: string; title: string | null; excerpt: string; platform: string }>;
}

export interface L3TopicSummary {
  taskType: "topic_modeling";
  algorithmVersion: string;
  sampleCount: number;
  vocabularySize: number;
  solver?: {
    nIter: number;
    converged: boolean;
    requestedTopics: number;
    requestedMaxVocab: number;
    autoSelectedK?: boolean;
    coherenceNpmi?: number;
    candidateScores?: Array<{ k: number; coherenceNpmi: number; redundancy: number; score: number }>;
    lowConfidenceUnassignedCount?: number;
  };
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

export type ResearchTaskStatusRecord = ({ scopeKind: "project"; projectId: string } |
  { scopeKind: "monitor"; monitorId: string } | { scopeKind: "adhoc" }) & {
  id: string;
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
  failureCode: string | null;
  retryCount: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export interface ResearchTaskResultRecord {
  task: ResearchTaskStatusRecord;
  scope: NormalizedAnalysisScope | NormalizedMonitorResearchScope;
  config: Record<string, unknown>;
  summary: (L3SentimentSummary | L3TopicSummary | DeepDiscoverySummary) & {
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

export const ResearchEvidenceExportQuery = Type.Object({
  format: Type.Optional(Type.Union([Type.Literal("json"), Type.Literal("markdown")])),
}, { additionalProperties: false });

export interface ResearchEvidenceExportItem {
  contentId: string;
  platform: DeepResearchDocument["platform"];
  authorHandle: string | null;
  community: string | null;
  url: string | null;
  publishedAt: string | null;
  metrics: DeepResearchDocument["metrics"];
  radar: DeepDiscoverySummary["radar"][number] | null;
  findings: NeedFinding[];
}

export interface ResearchEvidencePack {
  schemaVersion: "pain-evidence-v1";
  task: { id: string; scopeKind: ResearchTaskStatusRecord["scopeKind"]; generation: number };
  scope: ResearchTaskResultRecord["scope"];
  analysis: DeepDiscoverySummary;
  coverage: {
    selection: "all_task_need_findings";
    contentCount: number;
    findingCount: number;
    includesDuplicates: true;
    truncated: false;
  };
  items: ResearchEvidenceExportItem[];
  caveats: string[];
  complete: true;
}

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
    needBucket: Type.Optional(Type.Union([Type.Literal("switching"), Type.Literal("solution_seeking"), Type.Literal("workflow_friction"), Type.Literal("pricing_friction"), Type.Literal("comparison")])),
    deduplicated: Type.Optional(Type.Boolean()),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 25000 })),
  },
  { additionalProperties: false },
);
export const ResearchTaskIdParams = Type.Pick(ResearchTaskParams, ["taskId"]);
export const AdhocDiscoveryPreviewInput = Type.Pick(CreateAdhocResearchTaskInput, ["scope"]);
export const MonitorDiscoveryPreviewInput = Type.Pick(CreateMonitorResearchTaskInput, ["scope"]);
export const ProjectDiscoveryPreviewInput = Type.Partial(Type.Pick(CreateResearchTaskInput, ["scope"]));
