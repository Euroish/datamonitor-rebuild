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
  AnalyticsOutlierSummary,
  AnalyticsSentimentOscillatorPoint,
  AnalyticsTrendPoint,
} from "@contracts/analytics";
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
  Stored as CommunityStoredReport,
} from "@contracts/community";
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
  CandidateMatrixCell,
  MonroeTerm,
  NeedBucket,
  OpportunityDisposition,
  ProductSelectionRole,
  SwitchingGraph,
  XPropagationSummary,
} from "@contracts/research-findings";

export type MonitorOverviewDto = Static<typeof MonitorOverview>;

export type {
  Actor,
  AnalyticsOutlierSummary,
  AnalyticsSentimentOscillatorPoint,
  AnalyticsTrendPoint,
  CandidateMatrixCell,
  CollectionSourcePreview,
  CommunityStoredReport,
  ContentTranslationDto,
  ContentTranslationVariantValue,
  FeedCardDto,
  FeedEventTypeValue,
  FeedModeValue,
  IntelMonitorDto,
  MonitorConfigValue,
  MonitorKindValue,
  MonroeTerm,
  NeedBucket,
  OpportunityDisposition,
  OpenTopicQueryValue,
  OpenTopicSavedQueryValue,
  ProductSelectionRole,
  ResearchCollectionRestriction,
  ResearchPlanCollectRequest,
  ResearchPlanPreviewRequest,
  SourceTarget,
  SwitchingGraph,
  TranslationFragmentDto,
  UserRssSubscriptionDto,
  XPropagationSummary,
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

export interface ContentDetailResponse {
  content: ContentRecordDto;
  translation: ContentTranslationDto | null;
}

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

export interface UserRssUnsubscribeResponse {
  deleted: true;
  sourcePaused: boolean;
  quota: UserRssSubscriptionQuotaDto;
}

export interface ResearchPlanPreviewResponse extends Partial<import("@contracts/collection").CollectionQuote> {
  requiresPreparation?: boolean;
  resolutionStatus: "matched_source" | "blocked" | "needs_admin_source" | "on_demand_available";
  purchase?: ({ unit: string; maximum: string } & ({ approval: "once" | "batch"; sourceRevision: number } | { approval?: undefined })) | null;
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
    type: SourceTarget["type"];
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
    commentSample?: { threads: number; perThread: number; requests: number };
  };
  blockers: string[];
  restrictions: ResearchCollectionRestriction[];
  fieldPolicy: {
    canEditTarget: boolean;
    canChooseProvider: boolean;
    canUseFallback: boolean;
    canIncludeComments: boolean;
    maxLookbackDays: number | null;
    maxBatchLimit: number;
    maxCommentsPerPost: number;
  };
}

export interface ResearchPlanCollectResponse {
  jobId: string;
  sourceId: string;
}

export interface AuthSessionResponse {
  user: Actor | null;
  publicRead: boolean;
  publicRegistration: boolean;
  turnstileSiteKey?: string;
  mfaActive?: boolean;
}

export interface MonitorsListResponse {
  monitors: IntelMonitorDto[];
}

export interface ContentListResponse {
  items: ContentRecordDto[];
  nextCursor: string | null;
}

export interface LoginChallengeResponse {
  mfaRequired?: boolean;
  challenge?: string;
  user?: Actor;
}

export interface SavedQueryRecord {
  id: string;
  name: string;
  createdAt?: string;
}
