import { queryOptions } from "@tanstack/react-query";
import { apiRequest } from "./client";
import type {
  CollectionSourcePreview,
  ContentDetailResponse,
  ContentListResponse,
  ContentThreadResponse,
  ContentTranslationBatchResponseDto,
  ContentTranslationDto,
  ContentTranslationVariantValue,
  FeedEventTypeValue,
  FeedModeValue,
  FeedStreamResponseDto,
  IntelMonitorDto,
  MonitorCreateRequest,
  MonitorMentionMatrixRequest,
  MonitorMentionMatrixResponse,
  MonitorOverviewDto,
  MonitorPlanPreviewDto,
  MonitorPostsResponse,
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
 * Light-projection feed stream query for the Reading landing surface.
 * Includes news/RSS lane so crawled articles and cover images appear immediately.
 */
export function feedStreamQueryOptions(mode: FeedModeValue, authGeneration: number) {
  return queryOptions({
    queryKey: ["feed", "stream", mode, authGeneration] as const,
    queryFn: async ({ signal }): Promise<FeedStreamResponseDto> => {
      const params = new URLSearchParams({
        mode,
        limit: "20",
        includeNews: "true",
      });
      const res = await apiRequest<FeedStreamResponseDto>(`/feed/stream?${params.toString()}`, {
        signal,
        authGeneration,
      });
      return res.data;
    },
    staleTime: 60_000,
    retry: false,
  });
}

/** Load next page of feed stream with bounded excludeIds (<= 120 UUIDs). */
export async function fetchMoreFeedStream(
  mode: FeedModeValue,
  excludeIds: readonly string[],
  authGeneration: number,
  signal?: AbortSignal,
): Promise<FeedStreamResponseDto> {
  const params = new URLSearchParams({
    mode,
    limit: "16",
    includeNews: "true",
  });
  const bounded = excludeIds.slice(-120);
  if (bounded.length > 0) {
    params.set("excludeIds", bounded.join(","));
  }
  const res = await apiRequest<FeedStreamResponseDto>(`/feed/stream?${params.toString()}`, {
    signal,
    authGeneration,
  });
  return res.data;
}

/** Record authenticated feed feedback event (bookmark / useful / open). */
export async function recordFeedEvent(
  eventType: FeedEventTypeValue,
  contentId: string,
  authGeneration: number,
): Promise<void> {
  await apiRequest<unknown>("/feed/events", {
    method: "POST",
    body: { events: [{ contentId, eventType }] },
    authGeneration,
  });
}

/** Fetch full cleaned article / post record + cached translation. */
export function contentDetailQueryOptions(
  contentId: string | null,
  authGeneration: number,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: ["content", "detail", contentId, authGeneration] as const,
    queryFn: async ({ signal }): Promise<ContentDetailResponse> => {
      const res = await apiRequest<ContentDetailResponse>(`/content/${contentId}`, {
        signal,
        authGeneration,
      });
      return res.data;
    },
    enabled: enabled && Boolean(contentId),
    staleTime: 120_000,
    retry: false,
  });
}

/** Fetch nested Reddit / X discussion thread for a content item. */
export function contentThreadQueryOptions(
  contentId: string | null,
  authGeneration: number,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: ["content", "thread", contentId, authGeneration] as const,
    queryFn: async ({ signal }): Promise<ContentThreadResponse> => {
      const res = await apiRequest<ContentThreadResponse>(
        `/content/${contentId}/thread?view=top`,
        {
          signal,
          authGeneration,
        },
      );
      return res.data;
    },
    enabled: enabled && Boolean(contentId),
    staleTime: 120_000,
    retry: false,
  });
}

/** Fetch or trigger on-demand single-item translation (`card` or `detail`). */
export function contentTranslationQueryOptions(
  contentId: string | null,
  variant: ContentTranslationVariantValue,
  authGeneration: number,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: ["content", "translation", contentId, variant, authGeneration] as const,
    queryFn: async ({ signal }): Promise<ContentTranslationDto> => {
      const params = new URLSearchParams({ variant, targetLang: "zh-CN" });
      const res = await apiRequest<ContentTranslationDto>(
        `/content/${contentId}/translation?${params.toString()}`,
        {
          signal,
          authGeneration,
        },
      );
      return res.data;
    },
    enabled: enabled && Boolean(contentId),
    staleTime: 300_000,
    retry: false,
  });
}

/** Batch translate up to 40 visible content items across any workspace or drawer. */
export async function fetchContentTranslationsBatch(
  ids: readonly string[],
  variant: ContentTranslationVariantValue,
  fillMissing: boolean,
  authGeneration: number,
  signal?: AbortSignal,
): Promise<ContentTranslationBatchResponseDto> {
  const unique = [...new Set(ids)].slice(0, 40);
  if (unique.length === 0) return { items: [], pendingIds: [] };
  const params = new URLSearchParams({
    ids: unique.join(","),
    variant,
    targetLang: "zh-CN",
    fillMissing: fillMissing ? "true" : "false",
  });
  const res = await apiRequest<ContentTranslationBatchResponseDto>(
    `/content/translations?${params.toString()}`,
    {
      signal,
      authGeneration,
    },
  );
  return res.data;
}

/** R Open: List published zero-login open topics. */
export function openTopicsListQueryOptions(authGeneration: number) {
  return queryOptions({
    queryKey: ["open-topics", "list", authGeneration] as const,
    queryFn: async ({ signal }): Promise<OpenTopicListResponseDto> => {
      const res = await apiRequest<OpenTopicListResponseDto>("/open/topics?limit=24", {
        signal,
        authGeneration,
      });
      return res.data;
    },
    staleTime: 60_000,
    retry: false,
  });
}

/** R Open: Single topic 7-day daily trend, communities, and clickable evidence posts. */
export function openTopicDetailQueryOptions(
  slug: string | null,
  query: OpenTopicQueryValue,
  authGeneration: number,
) {
  return queryOptions({
    queryKey: [
      "open-topics",
      "detail",
      slug,
      query.from ?? "",
      query.to ?? "",
      query.community ?? "",
      query.query ?? "",
      query.cursor ?? "",
      query.limit ?? 20,
      authGeneration,
    ] as const,
    queryFn: async ({ signal }): Promise<OpenTopicResponseDto> => {
      const params = new URLSearchParams();
      if (query.from) params.set("from", query.from);
      if (query.to) params.set("to", query.to);
      if (query.community) params.set("community", query.community);
      if (query.query) params.set("query", query.query);
      if (query.cursor) params.set("cursor", query.cursor);
      if (query.limit) params.set("limit", String(query.limit));
      const qs = params.toString();
      const res = await apiRequest<OpenTopicResponseDto>(
        `/open/topics/${encodeURIComponent(slug ?? "")}${qs ? `?${qs}` : ""}`,
        {
          signal,
          authGeneration,
        },
      );
      return res.data;
    },
    enabled: Boolean(slug),
    staleTime: 45_000,
    retry: false,
  });
}

/** R Open: Save current open-topic view into user workspace queries (requires sign-in). */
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

/** Live monitor overview (KPIs, timeline, SoV, cooccurringTerms, topAuthors, communities). */
export function monitorOverviewQueryOptions(
  monitorId: string | null,
  days: number,
  authGeneration: number,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: ["intelligence", "monitor-overview", monitorId, days, authGeneration] as const,
    queryFn: async ({ signal }): Promise<MonitorOverviewDto> => {
      const params = new URLSearchParams({ days: String(days), bucket: "1d" });
      const res = await apiRequest<MonitorOverviewDto>(
        `/intelligence/monitors/${monitorId}/overview?${params.toString()}`,
        {
          signal,
          authGeneration,
        },
      );
      return res.data;
    },
    enabled: enabled && Boolean(monitorId),
    staleTime: 45_000,
    retry: false,
  });
}

/** Live monitor posts sharing exact window.from / window.to with overview chart. */
export function monitorPostsQueryOptions(
  monitorId: string | null,
  filters: {
    from?: string;
    to?: string;
    platform?: string;
    community?: string;
    author?: string;
    domain?: string;
    sort?: "heat" | "score" | "comments" | "views" | "newest";
    limit?: number;
  },
  authGeneration: number,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: [
      "intelligence",
      "monitor-posts",
      monitorId,
      filters.from ?? "",
      filters.to ?? "",
      filters.platform ?? "",
      filters.community ?? "",
      filters.author ?? "",
      filters.domain ?? "",
      filters.sort ?? "heat",
      filters.limit ?? 30,
      authGeneration,
    ] as const,
    queryFn: async ({ signal }): Promise<MonitorPostsResponse> => {
      const params = new URLSearchParams();
      if (filters.from) params.set("from", filters.from);
      if (filters.to) params.set("to", filters.to);
      if (filters.platform) params.set("platform", filters.platform);
      if (filters.community) params.set("community", filters.community);
      if (filters.author) params.set("author", filters.author);
      if (filters.domain) params.set("domain", filters.domain);
      if (filters.sort) params.set("sort", filters.sort);
      params.set("limit", String(filters.limit ?? 30));
      const res = await apiRequest<MonitorPostsResponse>(
        `/intelligence/monitors/${monitorId}/posts?${params.toString()}`,
        {
          signal,
          authGeneration,
        },
      );
      return res.data;
    },
    enabled: enabled && Boolean(monitorId),
    staleTime: 45_000,
    retry: false,
  });
}

export function contentSearchQueryOptions(query: string, authGeneration: number) {
  const trimmed = query.trim();
  return queryOptions({
    queryKey: ["content", "search", trimmed, authGeneration] as const,
    queryFn: async ({ signal }): Promise<ContentListResponse> => {
      const params = new URLSearchParams({ query: trimmed, limit: "10" });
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

/** Heavy R6 Discovery query (gated by HeavyQueryGate <= 2). */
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

/** Heavy R6 Monitor Mention Matrix (7161345): directly runs on a monitor without project setup. */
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
