/**
 * Zero-runtime shared backend contract types.
 * Strict rule: ONLY `import type` / `export type` from `@contracts/*`.
 * Never hand-write duplicate DTO interfaces in `apps/web`.
 */
import type { Static } from "@sinclair/typebox";
import type { Actor } from "@contracts/access";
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
import type { Content } from "@contracts/content";
import type { FeedCardDto, FeedModeValue, FeedStreamResponse } from "@contracts/feed";
import type {
  IntelMonitorDto,
  MonitorConfigValue,
  MonitorCreateBody,
  MonitorKindValue,
  MonitorPlanPreview,
} from "@contracts/intelligence";
import type {
  OpenTopicListResponse,
  OpenTopicQueryValue,
  OpenTopicResponse,
  OpenTopicSavedQueryValue,
} from "@contracts/open-topics";
import type {
  MonitorMentionMatrixRequest,
  MonitorMentionMatrixResponse,
  MonitorResearchDiscoveryRequest,
  MonitorResearchDiscoveryResponse,
} from "@contracts/research";

export type {
  Actor,
  CollectionSourcePreview,
  FeedCardDto,
  FeedModeValue,
  IntelMonitorDto,
  MonitorConfigValue,
  MonitorKindValue,
  MonitorMentionMatrixRequest,
  MonitorMentionMatrixResponse,
  MonitorResearchDiscoveryRequest,
  MonitorResearchDiscoveryResponse,
  OpenTopicQueryValue,
  OpenTopicSavedQueryValue,
  ResearchCollectionRestriction,
  ResearchPlanCollectRequest,
  ResearchPlanPreviewRequest,
  SourceTarget,
  UserRssSubscriptionDto,
};

export type FeedStreamResponseDto = Static<typeof FeedStreamResponse>;
export type ContentRecordDto = Static<typeof Content>;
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
