import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { apiRequest } from "./client";
import type {
  CollectionSourcePreview,
  ContentDetailResponse,
  ContentListResponse,
  ContentThreadResponse,
  ContentTranslationBatchResponseDto,
  ContentTranslationVariantValue,
  FeedEventTypeValue,
  FeedModeValue,
  FeedStreamResponseDto,
  IntelMonitorDto,
  MonitorCreateRequest,
  MonitorPlanPreviewDto,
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

/** One bounded recommendation round, owned entirely by the query cache. */
export function feedStreamQueryOptions(mode: FeedModeValue, authGeneration: number, channelScope = "all") {
  return infiniteQueryOptions({
    queryKey: ["feed", "stream", "core-v2", mode, channelScope, authGeneration] as const,
    initialPageParam: null as string | number | null,
    queryFn: async ({ signal, pageParam }) => {
      const params = new URLSearchParams({ channelScope, limit: "40" });
      if (mode === "hot") {
        if (channelScope === "social") params.set("lens", "discussion");
        params.set("window", "7d");
      }
      params.set("mode", mode);
      params.set("includeNews", String(channelScope !== "social"));
      if (pageParam !== null) params.set("cursor", String(pageParam));
      type Round = FeedStreamResponseDto & { meta: { nextCursor?: string | null; effectiveWindow?: string } };
      const { data } = await apiRequest<Round>(`/feed/stream?${params}`, { signal, authGeneration });
      return { items: data.items, window: data.meta.effectiveWindow, next: data.meta.nextCursor ?? null };
    },
    getNextPageParam: last => last.next ?? undefined,
    staleTime: 60_000,
    retry: false,
  });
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

/** Batch translate up to 40 visible content items across any workspace or drawer. */
export async function fetchContentTranslationsBatch(
  ids: readonly string[],
  variant: ContentTranslationVariantValue,
  authGeneration: number,
  signal?: AbortSignal,
): Promise<ContentTranslationBatchResponseDto> {
  const unique = [...new Set(ids)].slice(0, 40);
  if (unique.length === 0) return { items: [], pendingIds: [] };
  const params = new URLSearchParams({
    ids: unique.join(","),
    variant,
    targetLang: "zh-CN",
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

function mergeTopicPages({ pages }: { pages: OpenTopicResponseDto[] }): OpenTopicResponseDto {
  const evidence: OpenTopicResponseDto["evidence"] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    for (const post of page.evidence) {
      if (seen.has(post.id)) continue;
      seen.add(post.id);
      evidence.push(post);
    }
  }
  return { ...pages[0]!, evidence, nextCursor: pages.at(-1)!.nextCursor };
}

export function openTopicDetailQueryOptions(
  slug: string | null,
  query: Omit<OpenTopicQueryValue, "cursor">,
  authGeneration: number,
) {
  return infiniteQueryOptions({
    queryKey: ["open-topics", "detail", slug, query, authGeneration] as const,
    initialPageParam: null as { cursor: string; from: string; to: string } | null,
    queryFn: async ({ signal, pageParam }) => {
      const { data } = await apiRequest<OpenTopicResponseDto>(`/open/topics/${encodeURIComponent(slug ?? "")}`, {
        query: { ...query, ...pageParam },
        signal,
        authGeneration,
      });
      return data;
    },
    getNextPageParam: (last, pages) => {
      if (!last.nextCursor) return undefined;
      const { from, to } = pages[0]!.topic.window;
      return { cursor: last.nextCursor, from, to };
    },
    select: mergeTopicPages,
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
  const res = await apiRequest<{ monitor: IntelMonitorDto }>("/intelligence/monitors", {
    method: "POST",
    body,
    idempotencyKey,
    authGeneration,
  });
  return res.data.monitor;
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
