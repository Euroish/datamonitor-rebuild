import { useEffect } from "react";
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, ApiError } from "@/api/client";
import { monitorsListQueryOptions } from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import type { CommunityDirectory as Authorized, Range } from "@contracts/community";

export type MarketSortKey =
  | "rising"
  | "posts"
  | "comments"
  | "heat"
  | "consistent"
  | "controversial";

type DirectoryItemAuth = Authorized["items"][number];
export type DirectoryItem =
  | DirectoryItemAuth
  | {
      subreddit: string;
      collectionState: "published" | DirectoryItemAuth["collectionState"];
      summary?: never;
    };

type CommunityDirectory = {
  window?: Range;
  items: DirectoryItem[];
  nextCursor: string | null;
};
type Cursor = { after: string; range?: Range };

export function useCommunityDirectory(
  view: string,
  search: string,
  days?: number,
  enabled = true,
  sort?: MarketSortKey,
) {
  const { isAuthenticated, authGeneration, status } = useAuthSession();
  return useInfiniteQuery({
    queryKey: ["communities", view, search, days, sort ?? "default", authGeneration],
    enabled: enabled && status !== "loading" && (days === undefined || isAuthenticated),
    staleTime: 180_000,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
    retry: (failures, error) =>
      days !== undefined && failures === 0 && error instanceof ApiError && error.status === 503,
    initialPageParam: { after: "" } as Cursor,
    queryFn: async ({ pageParam: { after, range }, signal }) => {
      const query = {
        view,
        search: search || undefined,
        after: after || undefined,
        limit: 50,
        sort: sort || undefined,
        summary: days === undefined ? undefined : true,
        ...(range ? { from: range.from, to: range.to } : { window: (days ?? 30) + "d" }),
      };
      return (
        await apiRequest<CommunityDirectory>("/intelligence/communities", {
          query,
          signal,
          authGeneration,
        })
      ).data;
    },
    getNextPageParam: (page) =>
      page.nextCursor ? { after: page.nextCursor, range: page.window } : undefined,
  });
}

export function useCommunityShortcuts(current?: string) {
  const { authGeneration, isAuthenticated } = useAuthSession();
  const client = useQueryClient();
  const monitors = useQuery(monitorsListQueryOptions(authGeneration, isAuthenticated));
  const recent = useQuery<string[]>({
    queryKey: ["recent-communities", authGeneration],
    initialData: [],
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  useEffect(() => {
    if (current)
      client.setQueryData<string[]>(["recent-communities", authGeneration], (old = []) =>
        [current, ...old.filter((n) => n !== current)].slice(0, 8),
      );
  }, [client, current, authGeneration]);
  const following = new Map<string, { monitorId: string; enabled: boolean }>();
  for (const monitor of monitors.data?.monitors ?? []) {
    const sub = monitor.config.subreddits?.[0];
    if (monitor.config.bindingMode === "bind_existing" && sub)
      following.set(sub.toLowerCase(), { monitorId: monitor.id, enabled: monitor.enabled });
  }
  return { recent: recent.data, following };
}
