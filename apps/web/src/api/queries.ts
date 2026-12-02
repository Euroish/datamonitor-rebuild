import { queryOptions } from "@tanstack/react-query";
import { apiRequest } from "./client";
import type {
  CollectionSourcePreview,
  ContentListResponse,
  FeedModeValue,
  FeedStreamResponseDto,
  IntelMonitorDto,
  MonitorCreateRequest,
  MonitorMentionMatrixRequest,
  MonitorMentionMatrixResponse,
  MonitorPlanPreviewDto,
  MonitorResearchDiscoveryRequest,
  MonitorResearchDiscoveryResponse,
  MonitorsListResponse,
  OpenTopicListResponseDto,
  OpenTopicQueryValue,
  OpenTopicResponseDto,
  OpenTopicSavedQueryValue,
  ResearchPlanCollectRequest,
  ResearchPlanCollectResponse,
  ResearchPlanPreviewRequest,
  ResearchPlanPreviewResponse,
  SavedQueryRecord,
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

export function openTopicsListQueryOptions() {
  return queryOptions({
    queryKey: ["open", "topics", "list"] as const,
    queryFn: async ({ signal }): Promise<OpenTopicListResponseDto> => {
      const res = await apiRequest<OpenTopicListResponseDto>("/open/topics?limit=20", {
        signal,
      });
      return res.data;
    },
    staleTime: 60_000,
    retry: false,
  });
}

export function openTopicDetailQueryOptions(
  slug: string | null,
  params: OpenTopicQueryValue,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: ["open", "topics", "detail", slug, params] as const,
    queryFn: async ({ signal }): Promise<OpenTopicResponseDto> => {
      const qs = new URLSearchParams();
      if (params.from) qs.set("from", params.from);
      if (params.to) qs.set("to", params.to);
      if (params.community) qs.set("community", params.community);
      if (params.query) qs.set("query", params.query);
      if (params.cursor) qs.set("cursor", params.cursor);
      if (params.limit) qs.set("limit", String(params.limit));
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      const res = await apiRequest<OpenTopicResponseDto>(`/open/topics/${slug}${suffix}`, {
        signal,
      });
      return res.data;
    },
    enabled: Boolean(slug) && enabled,
    staleTime: 30_000,
    retry: false,
  });
}

export async function saveOpenTopicQuery(
  name: string,
  openTopic: OpenTopicSavedQueryValue,
  authGeneration: number,
): Promise<SavedQueryRecord> {
  const res = await apiRequest<SavedQueryRecord>("/workspace/queries", {
    method: "POST",
    body: { name, openTopic },
    authGeneration,
  });
  return res.data;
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

/** Heavy R6 Monitor Mention Matrix (98d0fbf): directly runs on a monitor without project setup. */
export async function runMonitorMentionMatrix(
  monitorId: string,
  body: MonitorMentionMatrixRequest,
  authGeneration: number,
  signal?: AbortSignal,
): Promise<MonitorMentionMatrixResponse> {
  const res = await apiRequest<MonitorMentionMatrixResponse>(
    `/intelligence/monitors/${monitorId}/research/mention-matrix`,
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
