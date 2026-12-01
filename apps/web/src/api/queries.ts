import { queryOptions } from "@tanstack/react-query";
import { apiRequest } from "./client";
import type {
  CollectionSourcePreview,
  ContentListResponse,
  FeedModeValue,
  FeedStreamResponseDto,
  IntelMonitorDto,
  MentionMatrixRequest,
  MentionMatrixResponse,
  MonitorCreateRequest,
  MonitorPlanPreviewDto,
  MonitorResearchDiscoveryRequest,
  MonitorResearchDiscoveryResponse,
  MonitorsListResponse,
  ResearchPlanCollectRequest,
  ResearchPlanCollectResponse,
  ResearchPlanPreviewRequest,
  ResearchPlanPreviewResponse,
  UserRssPreviewRequest,
  UserRssSubscribeRequest,
  UserRssSubscribeResponseDto,
  UserRssSubscriptionDto,
  UserRssSubscriptionListDto,
  UserRssSubscriptionPatchRequest,
  UserRssUnsubscribeResponse,
} from "./contracts";

/**
 * Centralized TanStack Query key & options factory.
 * - Single source of truth for endpoints, staleTime, AbortSignal, and authGeneration scoping.
 * - Backend contract updates touch ONE file instead of scattering across feature views.
 */
export function feedStreamQueryOptions(mode: FeedModeValue, authGeneration: number) {
  return queryOptions({
    queryKey: ["feed", "stream", mode, authGeneration] as const,
    queryFn: async ({ signal }): Promise<FeedStreamResponseDto> => {
      const res = await apiRequest<FeedStreamResponseDto>(`/feed/stream?mode=${mode}&limit=20`, {
        signal,
        authGeneration,
      });
      return res.data;
    },
    staleTime: 60_000,
    retry: false,
  });
}

export function monitorsListQueryOptions(authGeneration: number, enabled: boolean) {
  return queryOptions({
    queryKey: ["intelligence", "monitors", authGeneration] as const,
    queryFn: async ({ signal }): Promise<MonitorsListResponse> => {
      const res = await apiRequest<MonitorsListResponse>("/intelligence/monitors", {
        signal,
        authGeneration,
      });
      return res.data;
    },
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

export function contentSearchQueryOptions(query: string, authGeneration: number) {
  const trimmed = query.trim();
  return queryOptions({
    queryKey: ["content", "search", trimmed, authGeneration] as const,
    queryFn: async ({ signal }): Promise<ContentListResponse> => {
      const params = new URLSearchParams({ query: trimmed, limit: "8" });
      const res = await apiRequest<ContentListResponse>(`/content?${params.toString()}`, {
        signal,
        authGeneration,
      });
      return res.data;
    },
    enabled: trimmed.length >= 2,
    staleTime: 30_000,
    retry: false,
  });
}

export function rssSubscriptionsQueryOptions(authGeneration: number, enabled: boolean) {
  return queryOptions({
    queryKey: ["sources", "subscriptions", authGeneration] as const,
    queryFn: async ({ signal }): Promise<UserRssSubscriptionListDto> => {
      const res = await apiRequest<UserRssSubscriptionListDto>("/sources/subscriptions", {
        signal,
        authGeneration,
      });
      return res.data;
    },
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}

export async function previewRssSubscription(
  body: UserRssPreviewRequest,
  authGeneration: number,
  signal?: AbortSignal,
): Promise<CollectionSourcePreview> {
  const res = await apiRequest<CollectionSourcePreview>("/sources/subscriptions/preview", {
    method: "POST",
    body,
    signal,
    authGeneration,
  });
  return res.data;
}

export async function subscribeRssSource(
  body: UserRssSubscribeRequest,
  authGeneration: number,
): Promise<UserRssSubscribeResponseDto> {
  const res = await apiRequest<UserRssSubscribeResponseDto>("/sources/subscriptions", {
    method: "POST",
    body,
    authGeneration,
  });
  return res.data;
}

export async function patchRssSubscription(
  id: string,
  body: UserRssSubscriptionPatchRequest,
  authGeneration: number,
): Promise<UserRssSubscriptionDto> {
  const res = await apiRequest<UserRssSubscriptionDto>(`/sources/subscriptions/${id}`, {
    method: "PATCH",
    body,
    authGeneration,
  });
  return res.data;
}

export async function deleteRssSubscription(
  id: string,
  authGeneration: number,
): Promise<UserRssUnsubscribeResponse> {
  const res = await apiRequest<UserRssUnsubscribeResponse>(`/sources/subscriptions/${id}`, {
    method: "DELETE",
    authGeneration,
  });
  return res.data;
}

export async function previewMonitorPlan(
  body: MonitorCreateRequest,
  authGeneration: number,
  signal?: AbortSignal,
): Promise<MonitorPlanPreviewDto> {
  const res = await apiRequest<MonitorPlanPreviewDto>("/intelligence/monitors/preview", {
    method: "POST",
    body,
    signal,
    authGeneration,
  });
  return res.data;
}

export async function createMonitor(
  body: MonitorCreateRequest,
  idempotencyKey: string,
  authGeneration: number,
): Promise<IntelMonitorDto> {
  const res = await apiRequest<IntelMonitorDto>("/intelligence/monitors", {
    method: "POST",
    body,
    idempotencyKey,
    authGeneration,
  });
  return res.data;
}

export async function previewResearchCollectionPlan(
  body: ResearchPlanPreviewRequest,
  authGeneration: number,
  signal?: AbortSignal,
): Promise<ResearchPlanPreviewResponse> {
  const res = await apiRequest<ResearchPlanPreviewResponse>(
    "/research/collection-plans/preview",
    {
      method: "POST",
      body,
      signal,
      authGeneration,
    },
  );
  return res.data;
}

export async function collectResearchPlan(
  body: ResearchPlanCollectRequest,
  idempotencyKey: string,
  authGeneration: number,
): Promise<ResearchPlanCollectResponse> {
  const res = await apiRequest<ResearchPlanCollectResponse>(
    "/research/collection-plans/collect",
    {
      method: "POST",
      body,
      idempotencyKey,
      authGeneration,
    },
  );
  return res.data;
}

/** Heavy R6 Discovery query guarded by HeavyQueryGate (<= 2 concurrent heavy requests). */
export async function runMonitorDiscovery(
  monitorId: string,
  body: MonitorResearchDiscoveryRequest,
  authGeneration: number,
  signal?: AbortSignal,
): Promise<MonitorResearchDiscoveryResponse> {
  const res = await apiRequest<MonitorResearchDiscoveryResponse>(
    `/intelligence/monitors/${monitorId}/research/discovery`,
    {
      method: "POST",
      body,
      heavy: true,
      signal,
      authGeneration,
    },
  );
  return res.data;
}

/** Heavy R6 Mention Matrix query guarded by HeavyQueryGate (<= 2 concurrent heavy requests). */
export async function runProjectMentionMatrix(
  projectId: string,
  body: MentionMatrixRequest,
  authGeneration: number,
  signal?: AbortSignal,
): Promise<MentionMatrixResponse> {
  const res = await apiRequest<MentionMatrixResponse>(
    `/projects/${projectId}/research/mention-matrix`,
    {
      method: "POST",
      body,
      heavy: true,
      signal,
      authGeneration,
    },
  );
  return res.data;
}
