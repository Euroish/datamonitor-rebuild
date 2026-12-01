import { queryOptions } from "@tanstack/react-query";
import { apiRequest } from "./client";
import type {
  ContentListResponse,
  FeedModeValue,
  FeedStreamResponseDto,
  MonitorsListResponse,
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
