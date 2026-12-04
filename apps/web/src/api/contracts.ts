/**
 * Zero-runtime shared backend contract types.
 * Strict rule: ONLY `import type` / `export type` from `@contracts/*`.
 * Never hand-write duplicate DTO interfaces in `apps/web`.
 */
import type { Static } from "@sinclair/typebox";
import type {
  AccountEmailStart,
  AccountRegistrationAccepted,
  AccountRegistrationFinish,
  Actor,
} from "@contracts/access";
import type {
  CollectionSourcePreview,
  ResearchCollectionRestriction,
  ResearchPlanCollectRequest,
  ResearchPlanPreviewRequest,
  SourceTarget,
  UserRssPreviewInput,
  UserRssSubscribeInput,
  UserRssSubscribeResponse,
  UserRssSubscriptionDto,
  UserRssSubscriptionList,
  UserRssSubscriptionPatch,
  UserRssSubscriptionQuota,
} from "@contracts/collection";
import type {
  Content,
  ContentTranslationBatchResponse,
  ContentTranslationDto,
  ContentTranslationVariantValue,
  TranslationFragmentDto,
} from "@contracts/content";
import type {
  FeedCardDto,
  FeedEventTypeValue,
  FeedModeValue,
  FeedStreamResponse,
} from "@contracts/feed";
import type {
  IntelMonitorDto,
  MonitorConfigValue,
  MonitorCreateBody,
  MonitorKindValue,
  MonitorOverview,
  MonitorPlanPreview,
} from "@contracts/intelligence";
import type {
  OpenTopicListResponse,
  OpenTopicQueryValue,
  OpenTopicResponse,
  OpenTopicSavedQueryValue,
} from "@contracts/open-topics";
import type {
  AdhocDiscoveryPreviewInput,
  AdhocResearchScopeRequest,
  CreateAdhocResearchTaskRequest,
  CreateMonitorResearchTaskRequest,
  L3SentimentSummary,
  L3TopicItem,
  L3TopicSummary,
  MonitorDiscoveryPreviewInput,
  MonitorMentionMatrixRequest,
  MonitorMentionMatrixResponse,
  MonitorResearchDiscoveryRequest,
  MonitorResearchDiscoveryResponse,
  ResearchEvidenceExportQuery,
  ResearchTaskEvidenceQuery,
  ResearchTaskResultRecord,
  ResearchTaskStatusRecord,
  ResearchTaskTypeValue,
  ResearchTranslations,
} from "@contracts/research";
import type {
  DeepDiscoverySummary,
  NeedBucket,
  NeedFinding,
  TextReference,
} from "@contracts/research-findings";

export type ResearchTranslationsDto = Static<typeof ResearchTranslations>;
export type AdhocDiscoveryPreviewRequest = Static<typeof AdhocDiscoveryPreviewInput>;
export type MonitorDiscoveryPreviewRequest = Static<typeof MonitorDiscoveryPreviewInput>;
export type ResearchTaskEvidenceQueryValue = Static<typeof ResearchTaskEvidenceQuery>;
export type ResearchEvidenceExportFormat = NonNullable<
  Static<typeof ResearchEvidenceExportQuery>["format"]
>;

export type {
  Actor,
  AdhocResearchScopeRequest,
  CollectionSourcePreview,
  ContentTranslationDto,
  ContentTranslationVariantValue,
  CreateAdhocResearchTaskRequest,
  CreateMonitorResearchTaskRequest,
  DeepDiscoverySummary,
  FeedCardDto,
  FeedEventTypeValue,
  FeedModeValue,
  IntelMonitorDto,
  L3SentimentSummary,
  L3TopicItem,
  L3TopicSummary,
  MonitorConfigValue,
  MonitorKindValue,
  MonitorMentionMatrixRequest,
  MonitorMentionMatrixResponse,
  MonitorResearchDiscoveryRequest,
  MonitorResearchDiscoveryResponse,
  NeedBucket,
  NeedFinding,
  OpenTopicQueryValue,
  OpenTopicSavedQueryValue,
  ResearchCollectionRestriction,
  ResearchPlanCollectRequest,
  ResearchPlanPreviewRequest,
  ResearchTaskResultRecord,
  ResearchTaskStatusRecord,
  ResearchTaskTypeValue,
  SourceTarget,
  TextReference,
  TranslationFragmentDto,
  UserRssSubscriptionDto,
};

export type RegistrationStartRequest = Static<typeof AccountEmailStart>;
export type RegistrationAccepted = Static<typeof AccountRegistrationAccepted>;
export type RegistrationFinishRequest = Static<typeof AccountRegistrationFinish>;
export type FeedStreamResponseDto = Static<typeof FeedStreamResponse>;
export type ContentRecordDto = Static<typeof Content>;
export type ContentTranslationBatchResponseDto = Static<typeof ContentTranslationBatchResponse>;
export type OpenTopicListResponseDto = Static<typeof OpenTopicListResponse>;
export type OpenTopicResponseDto = Static<typeof OpenTopicResponse>;
export type UserRssPreviewRequest = Static<typeof UserRssPreviewInput>;
export type UserRssSubscribeRequest = Static<typeof UserRssSubscribeInput>;
export type UserRssSubscribeResponseDto = Static<typeof UserRssSubscribeResponse>;
export type UserRssSubscriptionListDto = Static<typeof UserRssSubscriptionList>;
export type UserRssSubscriptionPatchRequest = Static<typeof UserRssSubscriptionPatch>;
export type UserRssSubscriptionQuotaDto = Static<typeof UserRssSubscriptionQuota>;
export type MonitorCreateRequest = Static<typeof MonitorCreateBody>;
export type MonitorPlanPreviewDto = Static<typeof MonitorPlanPreview>;
export type MonitorOverviewDto = Static<typeof MonitorOverview>;

/** Exact response payload of GET /v1/content/:id */
export interface ContentDetailResponse {
  content: ContentRecordDto;
  translation: ContentTranslationDto | null;
}

/** Exact response payload of GET /v1/content/:id/thread */
export interface ContentThreadNode {
  item: ContentRecordDto;
  depth: number;
  isOp: boolean;
  parentId: string | null;
  contextMissing: boolean;
  matched: boolean;
}

export interface ContentThreadResponse {
  root: ContentRecordDto;
  nodes: ContentThreadNode[];
  contextMissing: boolean;
  capped: boolean;
}

/** Exact item shape of GET /v1/intelligence/monitors/:id/posts (src/modules/intelligence/analytics.ts) */
export interface MonitorPostItem {
  id: string;
  platform: string;
  kind: string;
  externalId: string;
  title: string | null;
  cleanExcerpt: string | null;
  url: string | null;
  publishedAt: string | null;
  authorHandle: string | null;
  authorDisplayName: string | null;
  authorAvatarUrl: string | null;
  authorVerified: boolean;
  authorFollowers: number | null;
  communityName: string | null;
  flair: string | null;
  externalDomain: string | null;
  intentTag: string | null;
  hashtags: string[];
  hasMedia: boolean;
  primaryMediaUrl: string | null;
  metricScore: number | null;
  metricComments: number | null;
  metricViews: number | null;
  metricLikes: number | null;
  metricReposts: number | null;
  metricBookmarks: number | null;
  upvoteRatio: number | null;
  engagementScore: number;
  discussionRatio: number;
  velocityScore: number;
  engagementRate: number | null;
}

export interface MonitorPostsResponse {
  totalCount: number;
  nextOffset: number | null;
  items: MonitorPostItem[];
}

/** Exact response payload of DELETE /v1/sources/subscriptions/:id */
export interface UserRssUnsubscribeResponse {
  deleted: true;
  sourcePaused: boolean;
  quota: UserRssSubscriptionQuotaDto;
}

/** Exact response payload of POST /v1/research/collection-plans/preview (src/modules/collection/plans.ts) */
export interface ResearchPlanPreviewResponse {
  resolutionStatus: "matched_source" | "blocked" | "needs_admin_source" | "on_demand_ready";
  executable: boolean;
  matchedSource: {
    id: string;
    label: string;
    platform: string;
    provider: string;
    target: SourceTarget;
    lastSuccessAt: string | null;
  } | null;
  resolvedTarget: {
    platform: string | null;
    type: "community" | "account" | "search";
    value: string;
  } | null;
  coverage: {
    status: "unknown" | "empty";
    existingItemCount: number;
    lastSuccessAt: string | null;
    timeWindowFilterMode?: string;
    sliceCount?: number;
    coveredSliceCount?: number;
    warnings?: string[];
    note: string;
  };
  reusableBatches: Array<{
    id: string;
    label: string;
    itemCount: number;
    visibility: "private" | "shared";
    createdAt: string;
  }>;
  estimate: {
    requests: number;
    systemResources: number;
    personalResources: number;
  };
  blockers: string[];
  restrictions: ResearchCollectionRestriction[];
  fieldPolicy: {
    canEditTarget: boolean;
    canChooseProvider: boolean;
    canUseFallback: boolean;
    canIncludeComments: boolean;
    maxLookbackDays: number;
    maxBatchLimit: number;
    maxCommentsPerPost: number;
  };
}

/** Exact response payload of POST /v1/research/collection-plans/collect */
export interface ResearchPlanCollectResponse {
  jobId: string;
  sourceId: string;
}

/** Exact response payload of POST /v1/{research|intelligence/monitors/:id/research}/discovery/preview */
export interface DeepDiscoveryPreviewResponse {
  totalScopedCount: number;
  availableTextCount: number;
  latestStoredAt: string | null;
  reusableTask: ResearchTaskStatusRecord | null;
  methodVersion: string;
  freshness: {
    staleAfterHours: number;
    needsCollection: boolean;
  };
  collection: {
    previewPath: string;
    collectPath: string;
    requiresConfirmation: boolean;
    automaticCollection: boolean;
  };
  analysis: {
    taskType: "discovery";
    coldStart: "submit_async_task";
  };
}

/** Exact response payload of GET /v1/{research|intelligence/monitors/:id/research}/tasks */
export interface ResearchTaskListResponse {
  dataVersion: string;
  tasks: ResearchTaskStatusRecord[];
}

export interface ResearchTaskEnvelope {
  task: ResearchTaskStatusRecord;
}

export interface ResearchTaskResultEnvelope {
  result: ResearchTaskResultRecord;
}

export interface ResearchDiscoveryEvidenceResponse {
  task: ResearchTaskStatusRecord;
  total: number;
  limit: number;
  offset: number;
  items: NeedFinding[];
}

/** Exact response payload of GET /v1/auth/session (src/modules/access/routes.ts) */
export interface AuthSessionResponse {
  user: Actor | null;
  publicRead: boolean;
  publicRegistration: boolean;
  turnstileSiteKey?: string;
  mfaActive?: boolean;
}

/** Exact response payload of GET /v1/intelligence/monitors */
export interface MonitorsListResponse {
  monitors: IntelMonitorDto[];
}

/** Exact response payload of GET /v1/content */
export interface ContentListResponse {
  items: ContentRecordDto[];
  nextCursor: string | null;
}

/** Login response: 200 completed OR 202 MFA challenge */
export interface LoginChallengeResponse {
  mfaRequired?: boolean;
  challenge?: string;
  user?: Actor;
}

/** Exact response payload of POST /v1/workspace/queries */
export interface SavedQueryRecord {
  id: string;
  name: string;
  createdAt?: string;
}
